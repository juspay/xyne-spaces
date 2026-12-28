import WebSocket, { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'http';
import type { Socket } from 'net';
import { v4 as uuidv4 } from 'uuid';
import { CallStatus, CallType } from '@xyne/shared';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { livekitService } from '@/services/liveKitService';
import { callEncryptionService } from '@/services/callEncryptionService';
import { authenticateUpgrade, isAllowedOrigin } from '@/routes/voiceInputStream';
import type { SocketScope } from '@/bypassAcl/websocketServices';
import {
  activateScribeRecordingData,
  findScribeRecorderNameData,
  findScribeRecordingData,
  finishScribeRecordingData,
} from '@/bypassAcl/scribeStreamServices';

/**
 * A Scribe recording without a LiveKit room. The recorder's browser streams its microphone here,
 * each Opus frame already encrypted with the call key, and this relays it to the call agent's
 * `/recordings/{callId}` (apps/call-agent-backend), which gets its key and transcribes as it does
 * in a room. Captions come back the same way, encrypted with the call key. Nothing here can read
 * either direction.
 *
 * Browser → here: `{type:"frames", id, frames:[{seq, ts, payload}]}` every 200 ms, `{type:"stop"}`.
 * Here → browser: `{type:"ack", id}` once a batch reached the agent, `{type:"packet", packet}`,
 * `{type:"ended"}`, `{type:"error", code}`.
 *
 * The recording starts when the socket opens (as on a room's first join) and ends on `stop`, or
 * RESUME_WITHIN_MS after the socket dropped unless the browser connected again, to any pod. The
 * browser keeps every batch not yet acknowledged and sends it again on the next connection.
 */

const PATH_PREFIX = '/api/calls/recordings/';
const PATH_SUFFIX = '/stream';
const RESUME_WITHIN_MS = 60_000;
// How long the agent may take to store the transcript after a stop.
const STOP_WITHIN_MS = 2 * 60_000;
const PING_EVERY_MS = 30_000;
const AGENT_DIAL_ATTEMPTS = 5;
// Batches held while the agent is being reached: two minutes of audio.
const MAX_PENDING_BATCHES = 600;
const MAX_FRAMES_PER_BATCH = 100;
const MAX_PAYLOAD_CHARS = 4_000;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const TICKET_TTL_SECONDS = 60 * 60;
const CONNECTION_TTL_SECONDS = 24 * 60 * 60;

export const scribeStreamPath = (callId: string): string =>
  `${PATH_PREFIX}${encodeURIComponent(callId)}${PATH_SUFFIX}`;

/** The recording a stream URL names, or null when the URL is not one. */
export function callIdOfStreamUrl(url: string | undefined): string | null {
  const path = (url ?? '').split('?')[0];
  if (!path.startsWith(PATH_PREFIX) || !path.endsWith(PATH_SUFFIX)) return null;
  const encoded = path.slice(PATH_PREFIX.length, -PATH_SUFFIX.length);
  if (!encoded || encoded.includes('/')) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

interface Frame {
  seq: number;
  ts: number;
  payload: string;
}

type BrowserMessage = { type: 'frames'; id: number; frames: Frame[] } | { type: 'stop' };

const isUint = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** A browser message, checked: what the agent is sent is rebuilt from it, never relayed raw. */
export function parseBrowserMessage(raw: string): BrowserMessage | null {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof msg !== 'object' || msg === null) return null;
  const m = msg as Record<string, unknown>;
  if (m.type === 'stop') return { type: 'stop' };
  if (m.type !== 'frames' || !isUint(m.id, Number.MAX_SAFE_INTEGER) || !Array.isArray(m.frames)) return null;
  if (m.frames.length > MAX_FRAMES_PER_BATCH) return null;
  const frames: Frame[] = [];
  for (const f of m.frames as Array<Record<string, unknown>>) {
    if (typeof f !== 'object' || f === null) return null;
    if (!isUint(f.seq, 0xffff) || !isUint(f.ts, 0xffffffff)) return null;
    if (typeof f.payload !== 'string' || !f.payload || f.payload.length > MAX_PAYLOAD_CHARS) return null;
    frames.push({ seq: f.seq, ts: f.ts, payload: f.payload });
  }
  return { type: 'frames', id: m.id, frames };
}

/** The call agent's socket for `callId`: the agent calls are dispatched to, as health-checked. */
async function agentRecordingUrl(callId: string): Promise<string | null> {
  const base = await livekitService.defaultTranscriptionAgentUrl();
  if (!base) return null;
  return `${base.replace(/\/+$/, '').replace(/^http/, 'ws')}/recordings/${encodeURIComponent(callId)}`;
}

/** One browser connection to a recording, and its agent connection. */
export class RecordingRelay {
  private agent: WebSocket | null = null;
  private agentReady = false;
  private pending: Array<{ id: number; data: string }> = [];
  private dialAttempts = 0;
  private stopping = false;
  private ended = false;
  private browserGone = false;
  private browserAlive = true;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly browser: WebSocket,
    private readonly callId: string,
    private readonly speaker: { name: string; identity: string },
    private readonly connection: number,
    private readonly scope: SocketScope,
  ) {}

  start(): void {
    this.browser.on('message', (data: RawData, isBinary: boolean) => this.onBrowserMessage(data, isBinary));
    this.browser.on('pong', () => {
      this.browserAlive = true;
    });
    this.browser.once('close', () => this.onBrowserClose());
    this.browser.on('error', (err: Error) => logger.warn(`[${this.callId}] scribe_stream_browser_error | ${err.message}`));
    const ping = setInterval(() => {
      if (!this.browserGone && !this.browserAlive) {
        this.browser.terminate(); // two pings unanswered: the close below follows
        return;
      }
      this.browserAlive = false;
      if (!this.browserGone) this.browser.ping();
      if (this.agentReady) this.agent?.ping();
    }, PING_EVERY_MS);
    this.timers.push(ping);
    logger.info(`[${this.callId}] scribe_stream_opened | connection=${this.connection}`);
    void this.dial();
  }

  private async dial(): Promise<void> {
    if (this.ended) return;
    const url = await agentRecordingUrl(this.callId).catch((error: unknown) => {
      logger.error(`[${this.callId}] scribe_stream_agent_url_failed | ${error}`);
      return null;
    });
    if (this.ended) return;
    if (!url) {
      logger.error(`[${this.callId}] scribe_stream_agent_unconfigured | no default role in transcription_agent_roles`);
      this.retryAgent();
      return;
    }
    const agent = new WebSocket(url, {
      headers: { 'x-api-key': config.transcriptionAgentApiKey },
      handshakeTimeout: 10_000,
      maxPayload: MAX_MESSAGE_BYTES,
    });
    this.agent = agent;
    this.agentReady = false;
    agent.once('open', () => void this.onAgentOpen(agent));
    agent.on('message', (data: RawData) => this.onAgentMessage(agent, data));
    agent.once('close', () => this.onAgentClose(agent));
    agent.on('unexpected-response', (_req, res) => {
      // 503: that pod is full or stopping; the next attempt reaches another.
      logger.warn(`[${this.callId}] scribe_stream_agent_refused | status=${res.statusCode}`);
      agent.terminate();
    });
    agent.on('error', (err: Error) => logger.warn(`[${this.callId}] scribe_stream_agent_error | ${err.message}`));
  }

  private async onAgentOpen(agent: WebSocket): Promise<void> {
    // The agent's /session must name a ticket recorded here, as a LiveKit dispatch is.
    const ticket = uuidv4();
    try {
      await redisService.recordAgentDispatch(ticket, this.callId, TICKET_TTL_SECONDS);
    } catch (error) {
      logger.error(`[${this.callId}] scribe_stream_ticket_failed | ${error}`);
      agent.close();
      return;
    }
    if (agent !== this.agent || agent.readyState !== WebSocket.OPEN) return;
    agent.send(JSON.stringify({ type: 'start', ticket, speaker: this.speaker }));
    this.agentReady = true;
    this.dialAttempts = 0;
    logger.info(`[${this.callId}] scribe_stream_agent_connected | pending_batches=${this.pending.length}`);
    for (const batch of this.pending.splice(0)) this.forward(batch.id, batch.data);
    if (this.stopping) agent.send(JSON.stringify({ type: 'stop' }));
  }

  private onAgentMessage(agent: WebSocket, data: RawData): void {
    if (agent !== this.agent) return;
    let type: unknown;
    try {
      type = (JSON.parse(data.toString()) as { type?: unknown }).type;
    } catch {
      return;
    }
    if (type === 'packet') {
      if (!this.browserGone) this.browser.send(data.toString());
    } else if (type === 'done') {
      void this.end('stopped');
    }
  }

  private onAgentClose(agent: WebSocket): void {
    if (agent !== this.agent) return;
    this.agent = null;
    this.agentReady = false;
    // The agent left before the recording ended (its pod stopping, a lost connection): another
    // continues from the transcript this one stored.
    this.retryAgent();
  }

  private retryAgent(): void {
    if (this.ended || (this.browserGone && !this.stopping)) return;
    if (++this.dialAttempts > AGENT_DIAL_ATTEMPTS) {
      logger.error(`[${this.callId}] scribe_stream_agent_unreachable | attempts=${AGENT_DIAL_ATTEMPTS}`);
      if (this.stopping) {
        void this.end('agent_unreachable');
      } else {
        this.sendBrowser({ type: 'error', code: 'agent_unavailable' });
        this.browser.close(1013, 'agent unavailable');
      }
      return;
    }
    this.timers.push(setTimeout(() => void this.dial(), Math.min(1000 * 2 ** (this.dialAttempts - 1), 8000)));
  }

  private onBrowserMessage(data: RawData, isBinary: boolean): void {
    const msg = isBinary ? null : parseBrowserMessage(data.toString());
    if (!msg) {
      logger.warn(`[${this.callId}] scribe_stream_bad_message`);
      this.browser.close(1008, 'bad message');
      return;
    }
    if (msg.type === 'stop') {
      if (this.stopping) return;
      this.stopping = true;
      logger.info(`[${this.callId}] scribe_stream_stop`);
      if (this.agentReady) this.agent?.send(JSON.stringify({ type: 'stop' }));
      this.timers.push(setTimeout(() => void this.end('stop_timeout'), STOP_WITHIN_MS));
      return;
    }
    if (this.stopping) return; // after a stop nothing more is heard
    const batch = JSON.stringify({ type: 'frames', frames: msg.frames });
    if (this.agentReady) {
      this.forward(msg.id, batch);
    } else if (this.pending.push({ id: msg.id, data: batch }) > MAX_PENDING_BATCHES) {
      // Unacknowledged, so the browser still has them all and sends them on its next connection.
      this.pending = [];
      this.sendBrowser({ type: 'error', code: 'agent_unavailable' });
      this.browser.close(1013, 'agent unavailable');
    }
  }

  private forward(id: number, batch: string): void {
    this.agent?.send(batch);
    this.sendBrowser({ type: 'ack', id });
  }

  private onBrowserClose(): void {
    this.browserGone = true;
    this.pending = [];
    if (this.ended || this.stopping) return; // a stop goes on to its end without the browser
    this.clearTimers();
    // The agent stores what it has and leaves; the next connection brings another.
    this.agent?.close();
    logger.info(`[${this.callId}] scribe_stream_dropped | connection=${this.connection}`);
    const timer = setTimeout(() => void this.endUnlessResumed(), RESUME_WITHIN_MS);
    timer.unref();
  }

  private async endUnlessResumed(): Promise<void> {
    try {
      if ((await redisService.scribeStreamConnection(this.callId)) !== this.connection) return;
      logger.info(`[${this.callId}] scribe_stream_resume_expired`);
      await finishScribeRecordingData(this.scope, this.callId);
    } catch (error) {
      logger.error(`[${this.callId}] scribe_stream_resume_check_failed | ${error}`);
    }
  }

  private async end(reason: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.clearTimers();
    logger.info(`[${this.callId}] scribe_stream_ended | reason=${reason}`);
    try {
      await finishScribeRecordingData(this.scope, this.callId);
    } catch (error) {
      logger.error(`[${this.callId}] scribe_stream_finish_failed | ${error}`);
    }
    this.sendBrowser({ type: 'ended' });
    if (!this.browserGone) this.browser.close(1000, 'ended');
    this.agent?.close();
  }

  private sendBrowser(msg: object): void {
    if (!this.browserGone && this.browser.readyState === WebSocket.OPEN) this.browser.send(JSON.stringify(msg));
  }

  private clearTimers(): void {
    for (const t of this.timers.splice(0)) clearTimeout(t);
  }
}

function refuse(socket: Socket, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
  socket.destroy();
}

export function attachScribeStreamHandler(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const callId = callIdOfStreamUrl(req.url);
    if (callId === null) return;
    if (!isAllowedOrigin(req)) {
      logger.warn(`[ScribeStream] rejected_origin | origin=${req.headers.origin ?? '(none)'}`);
      refuse(socket, '403 Forbidden');
      return;
    }

    void (async () => {
      try {
        const user = await authenticateUpgrade(req, (req.url ?? '').split('?')[0]);
        if (!user) return refuse(socket, '401 Unauthorized');
        // Outside any HTTP request: every query runs in the recorder's workspace, from their token.
        const scope: SocketScope = { userId: user.userId, workspaceId: user.workspaceId };
        const call = await findScribeRecordingData(scope, callId);
        // Only its own recorder streams to a recording, and only an encrypted one: the agent opens
        // nothing but the call key's frames.
        if (
          !call ||
          call.callType !== CallType.HEADLESS ||
          call.createdByUserId !== user.userId ||
          call.workspaceId !== user.workspaceId ||
          !callEncryptionService.isCallEncrypted(call)
        ) {
          return refuse(socket, '404 Not Found');
        }
        if (call.status === CallStatus.ENDED || call.status === CallStatus.CANCELLED) {
          return refuse(socket, '409 Conflict');
        }
        const activated = await activateScribeRecordingData(scope, callId);
        if (activated !== 'activated' && activated !== 'rejoined') {
          logger.error(`[${callId}] scribe_stream_activation_failed | result=${activated}`);
          return refuse(socket, '500 Internal Server Error');
        }
        const connection = await redisService.nextScribeStreamConnection(callId, CONNECTION_TTL_SECONDS);
        const profile = await findScribeRecorderNameData(scope);
        const speaker = { name: profile?.displayName || profile?.name || 'Unknown', identity: user.userId };
        wss.handleUpgrade(req, socket, head, ws => new RecordingRelay(ws, callId, speaker, connection, scope).start());
      } catch (error) {
        logger.error(`[ScribeStream] upgrade_failed | call_id=${callId}, error=${error}`);
        refuse(socket, '500 Internal Server Error');
      }
    })();
  });

  logger.info(`[ScribeStream] WS upgrade handler registered at ${PATH_PREFIX}:callId${PATH_SUFFIX}`);
}
