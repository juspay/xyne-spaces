import WebSocket, { WebSocketServer } from 'ws';
import type { RawData } from 'ws';
import type { Server as HttpServer, IncomingMessage } from 'http';
import type { Socket } from 'net';
import { v4 as uuidv4 } from 'uuid';
import { CallStatus, CallType } from '@xyne/shared';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { getCallIntent, isSocketRecording } from '@/database/repositories/callRepository';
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
  touchScribeRecordingData,
} from '@/bypassAcl/scribeStreamServices';

/**
 * A Scribe recording without a LiveKit room. The recorder's browser streams its microphone here,
 * each Opus frame already encrypted with the call key, and this relays it to the call agent's
 * `/recordings/{callId}` (apps/call-agent-backend), which gets its key and transcribes as it does
 * in a room. Captions come back the same way, encrypted with the call key. Nothing here can read
 * either direction.
 *
 * Browser → here: `{type:"frames", id, age, frames:[{seq, ts, payload}]}` every 200 ms (`age`: ms since
 * they were recorded), `{type:"stop"}`.
 * Here → browser: `{type:"open"}` once the recording is accepted, `{type:"ack", id}` once the agent took
 * a batch, `{type:"packet", packet}`, `{type:"alive"}` every few seconds, `{type:"stopping"}` once the
 * stop is recorded, `{type:"ended"}` once the transcript is stored, `{type:"error", code}`. A refusal is
 * a close code (CLOSE), as a browser cannot read an HTTP status.
 *
 * The recording starts when the socket is accepted (as on a room's first join) and ends on `stop`, or
 * RESUME_WITHIN_MS after the socket dropped unless the browser connected again, to any pod. If this
 * pod dies first, the call validation worker ends it once its heartbeat is old. The browser keeps every
 * batch not yet acknowledged for its next connection; this keeps them for the next agent.
 */

const PATH_PREFIX = '/api/calls/recordings/';
const PATH_SUFFIX = '/stream';
const RESUME_WITHIN_MS = 60_000;
// How long the agent may take to store the transcript after a stop.
const STOP_WITHIN_MS = 2 * 60_000;
// How often both ends are pinged; one that has not answered by the next is gone.
const PING_EVERY_MS = 10_000;
// How often the recording's row is marked alive (STALE_MS in services/socketRecordingLiveness.ts).
const HEARTBEAT_EVERY_MS = 60_000;
// How long an agent may take to open its session and load the transcript.
const AGENT_READY_WITHIN_MS = 45_000;
const AGENT_DIAL_ATTEMPTS = 5;
// Batches held until an agent takes them: a minute, as in the browser (MAX_UNACKED_BATCHES in socketRecorder.ts).
const MAX_HELD_BATCHES = 300;
const MAX_AGE_MS = 10 * 60_000;
const MAX_STREAMS_PER_USER = 3;
const MAX_FRAMES_PER_BATCH = 100;
const MAX_PAYLOAD_CHARS = 4_000;
const MAX_MESSAGE_BYTES = 1024 * 1024;
const TICKET_TTL_SECONDS = 60 * 60;
const CONNECTION_TTL_SECONDS = 24 * 60 * 60;

/** Close codes for what an HTTP status would say; socketRecorder.ts reads them. */
const CLOSE = {
  superseded: 4001,
  unauthorized: 4401,
  notFound: 4404,
  over: 4409,
  tooMany: 4429,
  failed: 1011,
  unavailable: 1013,
} as const;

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

type BrowserMessage = { type: 'frames'; id: number; age: number; frames: Frame[] } | { type: 'stop' };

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
  const age = m.age ?? 0;
  if (!isUint(age, Number.MAX_SAFE_INTEGER)) return null;
  const frames: Frame[] = [];
  for (const f of m.frames as Array<Record<string, unknown>>) {
    if (typeof f !== 'object' || f === null) return null;
    if (!isUint(f.seq, 0xffff) || !isUint(f.ts, 0xffffffff)) return null;
    if (typeof f.payload !== 'string' || !f.payload || f.payload.length > MAX_PAYLOAD_CHARS) return null;
    frames.push({ seq: f.seq, ts: f.ts, payload: f.payload });
  }
  return { type: 'frames', id: m.id, age: Math.min(age, MAX_AGE_MS), frames };
}

/** The call agent's socket for `callId`: the agent /initiate resolved for the recorder. */
async function agentRecordingUrl(callId: string, agentName: string | undefined): Promise<string | null> {
  const base = await livekitService.transcriptionAgentUrl(agentName);
  if (!base) return null;
  return `${base.replace(/\/+$/, '').replace(/^http/, 'ws')}/recordings/${encodeURIComponent(callId)}`;
}

/** The recording a relay carries, and whose it is. */
export interface RelayedRecording {
  callId: string;
  /** The Call row's own id. */
  rowId: string;
  agentName?: string;
  speaker: { name: string; identity: string };
  scope: SocketScope;
  /** This connection's number among the recording's (redisService.nextScribeStreamConnection). */
  connection: number;
}

interface HeldBatch {
  frames: Frame[];
  recordedAt: number;
}

/** One browser connection to a recording, and its agent connection. */
export class RecordingRelay {
  private agent: WebSocket | null = null;
  /** The agent has its session and takes audio: an open socket alone does not mean it can. */
  private agentReady = false;
  private agentAlive = true;
  /** Batches no agent has acknowledged, oldest first. */
  private held = new Map<number, HeldBatch>();
  private dialAttempts = 0;
  private stopping = false;
  private ended = false;
  private browserGone = false;
  private browserAlive = true;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly browser: WebSocket,
    private readonly recording: RelayedRecording,
  ) {}

  private get callId(): string {
    return this.recording.callId;
  }

  start(): void {
    this.browser.on('message', (data: RawData, isBinary: boolean) => this.onBrowserMessage(data, isBinary));
    this.browser.on('pong', () => {
      this.browserAlive = true;
    });
    this.browser.once('close', () => this.onBrowserClose());
    this.browser.on('error', (err: Error) => logger.warn(`[${this.callId}] scribe_stream_browser_error | ${err.message}`));
    this.timers.push(
      setInterval(() => this.checkAlive(), PING_EVERY_MS),
      setInterval(() => this.heartbeat(), HEARTBEAT_EVERY_MS),
    );
    logger.info(`[${this.callId}] scribe_stream_opened | connection=${this.recording.connection}`);
    this.sendBrowser({ type: 'open' });
    void this.dial();
  }

  /** Leaves the recording to a newer connection. */
  supersede(): void {
    if (this.ended || this.browserGone || this.stopping) return;
    logger.info(`[${this.callId}] scribe_stream_superseded | connection=${this.recording.connection}`);
    this.browser.close(CLOSE.superseded, 'superseded');
    this.onBrowserClose();
  }

  private checkAlive(): void {
    if (!this.browserGone) {
      if (!this.browserAlive) {
        this.browser.terminate(); // the close handler follows
        return;
      }
      this.browserAlive = false;
      this.browser.ping();
      this.sendBrowser({ type: 'alive' });
    }
    if (this.agentReady && this.agent) {
      if (!this.agentAlive) {
        logger.warn(`[${this.callId}] scribe_stream_agent_silent`);
        this.agent.terminate(); // what it did not acknowledge goes to the next one
      } else {
        this.agentAlive = false;
        this.agent.ping();
      }
    }
    // The newer connection may be on another pod.
    redisService
      .scribeStreamConnection(this.callId)
      .then(latest => {
        if (latest > this.recording.connection) this.supersede();
      })
      .catch((error: unknown) => logger.warn(`[${this.callId}] scribe_stream_connection_check_failed | ${error}`));
  }

  private heartbeat(): void {
    if (this.stopping || this.ended) return;
    touchScribeRecordingData(this.recording.scope, this.callId, this.recording.rowId).catch((error: unknown) =>
      logger.warn(`[${this.callId}] scribe_stream_heartbeat_failed | ${error}`),
    );
  }

  private async dial(): Promise<void> {
    if (this.over()) return;
    const url = await agentRecordingUrl(this.callId, this.recording.agentName).catch((error: unknown) => {
      logger.error(`[${this.callId}] scribe_stream_agent_url_failed | ${error}`);
      return null;
    });
    if (this.over()) return;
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
    const readyTimer = setTimeout(() => {
      logger.warn(`[${this.callId}] scribe_stream_agent_not_ready`);
      agent.terminate();
    }, AGENT_READY_WITHIN_MS);
    this.timers.push(readyTimer);
    agent.once('open', () => void this.onAgentOpen(agent));
    agent.on('message', (data: RawData) => this.onAgentMessage(agent, data, readyTimer));
    agent.on('pong', () => {
      if (agent === this.agent) this.agentAlive = true;
    });
    agent.once('close', () => {
      clearTimeout(readyTimer);
      this.onAgentClose(agent);
    });
    agent.on('unexpected-response', (_req, res) => {
      // 503: that pod is full or stopping; the next attempt reaches another.
      logger.warn(`[${this.callId}] scribe_stream_agent_refused | status=${res.statusCode}`);
      agent.terminate();
    });
    agent.on('error', (err: Error) => logger.warn(`[${this.callId}] scribe_stream_agent_error | ${err.message}`));
  }

  /** Nothing is left for an agent to do here. */
  private over(): boolean {
    return this.ended || (this.browserGone && !this.stopping);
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
    agent.send(JSON.stringify({ type: 'start', ticket, speaker: this.recording.speaker }));
  }

  private onAgentReady(agent: WebSocket): void {
    this.agentReady = true;
    this.agentAlive = true;
    this.dialAttempts = 0;
    logger.info(`[${this.callId}] scribe_stream_agent_ready | held_batches=${this.held.size}`);
    for (const [id, batch] of this.held) this.forward(id, batch);
    if (this.stopping) agent.send(JSON.stringify({ type: 'stop' }));
  }

  private onAgentMessage(agent: WebSocket, data: RawData, readyTimer: NodeJS.Timeout): void {
    if (agent !== this.agent) return;
    let msg: { type?: unknown; id?: unknown };
    try {
      msg = JSON.parse(data.toString()) as { type?: unknown; id?: unknown };
    } catch {
      return;
    }
    if (msg.type === 'ready') {
      clearTimeout(readyTimer);
      if (!this.agentReady) this.onAgentReady(agent);
    } else if (msg.type === 'ack' && typeof msg.id === 'number') {
      if (this.held.delete(msg.id)) this.sendBrowser({ type: 'ack', id: msg.id });
    } else if (msg.type === 'packet') {
      if (!this.browserGone) this.browser.send(data.toString());
    } else if (msg.type === 'done' && this.stopping) {
      this.end('stopped');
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
    if (this.over()) return;
    if (++this.dialAttempts > AGENT_DIAL_ATTEMPTS) {
      logger.error(`[${this.callId}] scribe_stream_agent_unreachable | attempts=${AGENT_DIAL_ATTEMPTS}`);
      if (this.stopping) this.end('agent_unreachable');
      else this.giveUp();
      return;
    }
    this.timers.push(setTimeout(() => void this.dial(), Math.min(1000 * 2 ** (this.dialAttempts - 1), 8000)));
  }

  /** No agent takes the audio: the browser says so instead of recording for nothing. */
  private giveUp(): void {
    this.sendBrowser({ type: 'error', code: 'agent_unavailable' });
    this.browser.close(CLOSE.unavailable, 'agent unavailable');
  }

  private onBrowserMessage(data: RawData, isBinary: boolean): void {
    const msg = isBinary ? null : parseBrowserMessage(data.toString());
    if (!msg) {
      logger.warn(`[${this.callId}] scribe_stream_bad_message`);
      this.browser.close(1008, 'bad message');
      return;
    }
    if (this.stopping) return; // after a stop nothing more is heard
    if (msg.type === 'stop') {
      this.stop();
      return;
    }
    const batch = { frames: msg.frames, recordedAt: Date.now() - msg.age };
    this.held.set(msg.id, batch);
    if (this.held.size > MAX_HELD_BATCHES) this.giveUp();
    else if (this.agentReady) this.forward(msg.id, batch);
  }

  private forward(id: number, { frames, recordedAt }: HeldBatch): void {
    this.agent?.send(JSON.stringify({ type: 'frames', id, age: Math.max(0, Date.now() - recordedAt), frames }));
  }

  /** The recording ends now, as when a recorder leaves a room; its transcript follows. */
  private stop(): void {
    this.stopping = true;
    logger.info(`[${this.callId}] scribe_stream_stop`);
    if (this.agentReady) this.agent?.send(JSON.stringify({ type: 'stop' }));
    this.timers.push(setTimeout(() => this.end('stop_timeout'), STOP_WITHIN_MS));
    void this.finish().then(() => this.sendBrowser({ type: 'stopping' }));
  }

  private async finish(endedAt?: Date): Promise<void> {
    try {
      await finishScribeRecordingData(this.recording.scope, this.callId, endedAt);
    } catch (error) {
      // The row stays active without a heartbeat, and the call validation worker ends it.
      logger.error(`[${this.callId}] scribe_stream_finish_failed | ${error}`);
    }
  }

  private onBrowserClose(): void {
    if (this.browserGone) return;
    this.browserGone = true;
    if (this.ended || this.stopping) return; // a stop goes on to its end without the browser
    this.held.clear(); // the browser has them all
    this.clearTimers();
    // The agent stores what it has and leaves; the next connection brings another.
    this.agent?.close();
    logger.info(`[${this.callId}] scribe_stream_dropped | connection=${this.recording.connection}`);
    const droppedAt = new Date();
    const timer = setTimeout(() => void this.endUnlessResumed(droppedAt), RESUME_WITHIN_MS);
    timer.unref();
  }

  private async endUnlessResumed(droppedAt: Date): Promise<void> {
    try {
      if ((await redisService.scribeStreamConnection(this.callId)) !== this.recording.connection) return;
    } catch (error) {
      logger.error(`[${this.callId}] scribe_stream_resume_check_failed | ${error}`);
      return; // the call validation worker ends it
    }
    logger.info(`[${this.callId}] scribe_stream_resume_expired`);
    await this.finish(droppedAt);
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.clearTimers();
    logger.info(`[${this.callId}] scribe_stream_ended | reason=${reason}, unheard_batches=${this.held.size}`);
    // `ended` promises a stored transcript; without the agent's `done` the last words may be missing.
    this.sendBrowser(reason === 'stopped' ? { type: 'ended' } : { type: 'error', code: 'transcript_unconfirmed' });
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

/** This pod's relay for each recording: a newer connection replaces it. */
const relays = new Map<string, RecordingRelay>();
const openStreams = new Map<string, number>();

/** Counts `ws` among the user's streams until it closes, which a refused one does too. */
function takePlace(ws: WebSocket, userId: string): void {
  openStreams.set(userId, (openStreams.get(userId) ?? 0) + 1);
  ws.once('close', () => {
    const left = (openStreams.get(userId) ?? 1) - 1;
    if (left > 0) openStreams.set(userId, left);
    else openStreams.delete(userId);
  });
}

/** The recording `callId` as its recorder may stream to it, or the close code that refuses it. */
async function admit(ws: WebSocket, req: IncomingMessage, callId: string): Promise<RelayedRecording | number> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const user = await authenticateUpgrade(req, url.pathname, url.searchParams.get('workspaceId') ?? undefined);
  if (!user) return CLOSE.unauthorized;
  // Outside any HTTP request: every query runs in the recorder's workspace, from their token.
  const scope: SocketScope = { userId: user.userId, workspaceId: user.workspaceId };
  const call = await findScribeRecordingData(scope, callId);
  // Only its own recorder streams to a recording, and only one made for this: the agent opens
  // nothing but the call key's frames.
  if (
    !call ||
    call.callType !== CallType.HEADLESS ||
    call.createdByUserId !== user.userId ||
    call.workspaceId !== user.workspaceId ||
    !isSocketRecording(call) ||
    !callEncryptionService.isCallEncrypted(call)
  ) {
    return CLOSE.notFound;
  }
  if (call.status === CallStatus.ENDED || call.status === CallStatus.CANCELLED) return CLOSE.over;
  // A reconnect replaces this pod's own relay, so it takes no further place.
  if (!relays.has(callId) && (openStreams.get(user.userId) ?? 0) >= MAX_STREAMS_PER_USER) return CLOSE.tooMany;
  if (ws.readyState === WebSocket.CLOSED) return CLOSE.failed; // its `close` has passed
  // Taken in the same step as the check, so connections opened together count each other.
  takePlace(ws, user.userId);
  const activated = await activateScribeRecordingData(scope, callId);
  if (activated !== 'activated' && activated !== 'rejoined') {
    logger.error(`[${callId}] scribe_stream_activation_failed | result=${activated}`);
    return CLOSE.failed;
  }
  const profile = await findScribeRecorderNameData(scope, callId);
  return {
    callId,
    rowId: call.id,
    agentName: getCallIntent(call)?.agentName,
    speaker: { name: profile?.displayName || profile?.name || 'Unknown', identity: user.userId },
    scope,
    connection: await redisService.nextScribeStreamConnection(callId, CONNECTION_TTL_SECONDS),
  };
}

async function accept(ws: WebSocket, req: IncomingMessage, callId: string): Promise<void> {
  // Nothing is read until the relay listens.
  ws.pause();
  ws.on('error', () => undefined);
  const admitted = await admit(ws, req, callId).catch((error: unknown) => {
    logger.error(`[ScribeStream] upgrade_failed | call_id=${callId}, error=${error}`);
    return CLOSE.failed;
  });
  if (typeof admitted === 'number') {
    logger.info(`[ScribeStream] refused | call_id=${callId}, code=${admitted}`);
    ws.resume();
    ws.close(admitted);
    return;
  }
  // Gone during the checks: its `close` has passed. The browser connects again, or the call validation worker ends it.
  if (ws.readyState === WebSocket.CLOSED) return;
  const relay = new RecordingRelay(ws, admitted);
  relays.get(callId)?.supersede();
  relays.set(callId, relay);
  ws.once('close', () => {
    if (relays.get(callId) === relay) relays.delete(callId);
  });
  relay.start();
  ws.resume();
}

export function attachScribeStreamHandler(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  httpServer.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const callId = callIdOfStreamUrl(req.url);
    if (callId === null) return;
    if (!isAllowedOrigin(req)) {
      logger.warn(`[ScribeStream] rejected_origin | origin=${req.headers.origin ?? '(none)'}`);
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    // Upgraded before the checks: Socket.IO ends an upgrade not answered within a second, and a
    // browser learns why it was refused only from a close code.
    wss.handleUpgrade(req, socket, head, ws => void accept(ws, req, callId));
  });

  logger.info(`[ScribeStream] WS upgrade handler registered at ${PATH_PREFIX}:callId${PATH_SUFFIX}`);
}
