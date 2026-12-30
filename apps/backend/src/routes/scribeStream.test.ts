/**
 * The Scribe recording socket: what the browser may send, and the relay to the call agent: a ticket
 * before any audio, audio held until an agent acknowledges it, captions back unread, and the end only
 * on a stop (or a drop nobody resumed). Then who may connect, and what they are told otherwise.
 */
import WebSocket, { WebSocketServer } from 'ws';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';

const recordAgentDispatch = jest.fn().mockResolvedValue(undefined);
const scribeStreamConnection = jest.fn().mockResolvedValue(0);
const nextScribeStreamConnection = jest.fn();
jest.mock('@/services/redisService', () => ({
  redisService: { recordAgentDispatch, scribeStreamConnection, nextScribeStreamConnection },
}));
const finishRecording = jest.fn().mockResolvedValue(undefined);
const findRecording = jest.fn();
const activateRecording = jest.fn();
jest.mock('@/bypassAcl/scribeStreamServices', () => ({
  finishScribeRecordingData: (_scope: unknown, ...args: unknown[]) => finishRecording(...args),
  findScribeRecordingData: (...args: unknown[]) => findRecording(...args),
  activateScribeRecordingData: (...args: unknown[]) => activateRecording(...args),
  findScribeRecorderNameData: async () => ({ displayName: 'Hari', name: null }),
  touchScribeRecordingData: jest.fn().mockResolvedValue(undefined),
}));
// The package root is its ESM build, which jest cannot load; the enums come from their source.
jest.mock('@xyne/shared', () => jest.requireActual('@xyne/shared/zero/types'));
jest.mock('@/database/repositories/callRepository', () => ({
  isSocketRecording: (call: { metadata?: { transport?: string } }) => call.metadata?.transport === 'socket',
  getCallIntent: (call: { metadata?: { intent?: unknown } }) => call.metadata?.intent,
}));
jest.mock('@/services/callEncryptionService', () => ({ callEncryptionService: { isCallEncrypted: () => true } }));
const transcriptionAgentUrl = jest.fn();
jest.mock('@/services/liveKitService', () => ({ livekitService: { transcriptionAgentUrl } }));
const authenticateUpgrade = jest.fn();
jest.mock('@/routes/voiceInputStream', () => ({ authenticateUpgrade, isAllowedOrigin: () => true }));

import { config } from '@/config/env';
import {
  RecordingRelay,
  attachScribeStreamHandler,
  callIdOfStreamUrl,
  parseBrowserMessage,
  scribeStreamPath,
} from '@/routes/scribeStream';

const frame = { seq: 1, ts: 960, payload: 'AQID' };

describe('parseBrowserMessage', () => {
  it('takes frames and stop', () => {
    expect(parseBrowserMessage(JSON.stringify({ type: 'frames', id: 3, frames: [frame] }))).toEqual({
      type: 'frames',
      id: 3,
      age: 0,
      frames: [frame],
    });
    expect(parseBrowserMessage('{"type":"stop"}')).toEqual({ type: 'stop' });
  });

  it.each([
    ['not json', 'nope'],
    ['a start (only the backend starts the agent)', JSON.stringify({ type: 'start', ticket: 't' })],
    ['no id', JSON.stringify({ type: 'frames', frames: [frame] })],
    ['a sequence number past 16 bits', JSON.stringify({ type: 'frames', id: 1, frames: [{ ...frame, seq: 65536 }] })],
    ['a negative timestamp', JSON.stringify({ type: 'frames', id: 1, frames: [{ ...frame, ts: -1 }] })],
    ['an empty payload', JSON.stringify({ type: 'frames', id: 1, frames: [{ ...frame, payload: '' }] })],
    ['too many frames', JSON.stringify({ type: 'frames', id: 1, frames: Array(101).fill(frame) })],
  ])('refuses %s', (_name, raw) => {
    expect(parseBrowserMessage(raw)).toBeNull();
  });

  it('drops fields the agent was not meant to get', () => {
    const msg = parseBrowserMessage(JSON.stringify({ type: 'frames', id: 1, frames: [{ ...frame, extra: 1 }], ticket: 'x' }));
    expect(msg).toEqual({ type: 'frames', id: 1, age: 0, frames: [frame] });
  });
});

describe('stream path', () => {
  it('round-trips the recording id', () => {
    expect(callIdOfStreamUrl(scribeStreamPath('rec 1/2'))).toBe('rec 1/2');
    expect(callIdOfStreamUrl(`${scribeStreamPath('rec-1')}?x=1`)).toBe('rec-1');
  });

  it('ignores other paths', () => {
    expect(callIdOfStreamUrl('/api/voice-input/stream')).toBeNull();
    expect(callIdOfStreamUrl('/api/calls/recordings//stream')).toBeNull();
    expect(callIdOfStreamUrl('/api/calls/recordings/a/b/stream')).toBeNull();
  });
});

describe('RecordingRelay', () => {
  let agentServer: WebSocketServer;
  let browserServer: WebSocketServer;
  let agentSockets: WebSocket[];
  let agentHeaders: Record<string, string | string[] | undefined>[];
  let agentStarts: Promise<Record<string, unknown>>[];
  let agentArrived: () => void;
  let relays: RecordingRelay[];

  const next = <T>(ws: WebSocket, pick: (m: Record<string, unknown>) => T | undefined): Promise<T> =>
    new Promise(resolve => {
      const onMessage = (data: WebSocket.RawData): void => {
        const got = pick(JSON.parse(data.toString()) as Record<string, unknown>);
        if (got !== undefined) {
          ws.off('message', onMessage);
          resolve(got);
        }
      };
      ws.on('message', onMessage);
    });
  const ofType = (type: string) => (m: Record<string, unknown>) => (m.type === type ? m : undefined);
  const closed = (ws: WebSocket): Promise<number> => new Promise(resolve => ws.once('close', code => resolve(code)));

  /** The `n`th agent connection and its start message, which is listened for from the moment it connects. */
  async function agentAt(n: number): Promise<{ agent: WebSocket; start: Record<string, unknown> }> {
    while (agentSockets.length <= n) await new Promise<void>(resolve => (agentArrived = resolve));
    return { agent: agentSockets[n], start: await agentStarts[n] };
  }

  /** The browser's end, and the agent's first message (with its socket). */
  async function connect(): Promise<{ browser: WebSocket; agent: WebSocket; start: Record<string, unknown> }> {
    const browser = new WebSocket(`ws://127.0.0.1:${(browserServer.address() as AddressInfo).port}`);
    await new Promise(resolve => browser.once('open', resolve));
    return { browser, ...(await agentAt(0)) };
  }

  const batch = (id: number): string => JSON.stringify({ type: 'frames', id, frames: [frame] });
  const ready = (agent: WebSocket): void => agent.send(JSON.stringify({ type: 'ready' }));
  const tick = (ms = 50): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

  beforeEach(async () => {
    jest.clearAllMocks();
    agentSockets = [];
    agentHeaders = [];
    agentStarts = [];
    agentArrived = () => undefined;
    relays = [];
    agentServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    agentServer.on('connection', (ws, req) => {
      agentStarts.push(next(ws, ofType('start')));
      agentSockets.push(ws);
      agentHeaders.push({ ...req.headers, path: req.url });
      agentArrived();
    });
    browserServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    browserServer.on('connection', ws => {
      const relay = new RecordingRelay(ws, {
        callId: 'rec-1',
        rowId: 'row-1',
        speaker: { name: 'Hari', identity: 'user-1' },
        scope: { userId: 'user-1', workspaceId: 'ws-1' },
        connection: 7,
      });
      relays.push(relay);
      relay.start();
    });
    await Promise.all([
      new Promise(resolve => agentServer.once('listening', resolve)),
      new Promise(resolve => browserServer.once('listening', resolve)),
    ]);
    transcriptionAgentUrl.mockResolvedValue(`http://127.0.0.1:${(agentServer.address() as AddressInfo).port}`);
    config.transcriptionAgentApiKey = 'agent-key';
  });

  afterEach(async () => {
    // Browsers first: a relay whose browser left brings no other agent.
    for (const ws of browserServer.clients) ws.terminate();
    await new Promise(resolve => setImmediate(resolve));
    for (const ws of agentSockets) ws.terminate();
    await new Promise(resolve => agentServer.close(resolve));
    await new Promise(resolve => browserServer.close(resolve));
  });

  it('starts the agent with a recorded ticket, relays both ways and ends on stop', async () => {
    const { browser, agent, start } = await connect();
    expect(agentHeaders[0]['x-api-key']).toBe('agent-key');
    expect(agentHeaders[0].path).toBe('/recordings/rec-1');
    expect(start).toEqual({ type: 'start', ticket: expect.any(String), speaker: { name: 'Hari', identity: 'user-1' } });
    expect(recordAgentDispatch).toHaveBeenCalledWith(start.ticket, 'rec-1', expect.any(Number));

    const frames = next(agent, ofType('frames'));
    const ack = next(browser, ofType('ack'));
    ready(agent);
    browser.send(batch(1));
    expect(await frames).toEqual({ type: 'frames', id: 1, age: expect.any(Number), frames: [frame] });
    agent.send(JSON.stringify({ type: 'ack', id: 1 }));
    expect(await ack).toEqual({ type: 'ack', id: 1 });

    const caption = next(browser, ofType('packet'));
    agent.send(JSON.stringify({ type: 'packet', packet: { iv: 'aXY=', value: 'dmFs' } }));
    expect(await caption).toEqual({ type: 'packet', packet: { iv: 'aXY=', value: 'dmFs' } });

    const stop = next(agent, ofType('stop'));
    browser.send(JSON.stringify({ type: 'stop' }));
    const stopping = next(browser, ofType('stopping'));
    await stop;
    await stopping;
    expect(finishRecording).toHaveBeenCalledWith('rec-1', undefined); // it ends now; its transcript follows

    const ended = next(browser, ofType('ended'));
    agent.send(JSON.stringify({ type: 'done' }));
    await ended;
    expect(finishRecording).toHaveBeenCalledTimes(1);
  });

  it('closes on a message it cannot read', async () => {
    const { browser } = await connect();
    const code = closed(browser);
    browser.send(JSON.stringify({ type: 'start', ticket: 'forged' }));
    expect(await code).toBe(1008);
  });

  it('lets a lost browser go without ending the recording', async () => {
    const { browser, agent } = await connect();
    const agentClosed = closed(agent);
    browser.close();
    await agentClosed; // the agent stores what it has; the next connection brings another
    expect(finishRecording).not.toHaveBeenCalled();
  });

  it('ends a dropped recording only when no connection came after it', async () => {
    await connect();
    const relay = relays[0] as unknown as { endUnlessResumed(droppedAt: Date): Promise<void> };
    const droppedAt = new Date(Date.now() - 60_000);
    scribeStreamConnection.mockResolvedValueOnce(8);
    await relay.endUnlessResumed(droppedAt);
    expect(finishRecording).not.toHaveBeenCalled();
    scribeStreamConnection.mockResolvedValueOnce(7);
    await relay.endUnlessResumed(droppedAt);
    expect(finishRecording).toHaveBeenCalledWith('rec-1', droppedAt); // not a minute later
  });

  it('gives the next agent what the first did not acknowledge, and only that', async () => {
    const { browser, agent } = await connect();
    ready(agent);
    const both = next(agent, m => (m.id === 2 ? m : undefined));
    browser.send(batch(1));
    browser.send(batch(2));
    await both;
    const ack = next(browser, ofType('ack'));
    agent.send(JSON.stringify({ type: 'ack', id: 1 }));
    await ack;
    agent.close();
    const { agent: replacement, start } = await agentAt(1);
    expect(recordAgentDispatch).toHaveBeenCalledTimes(2);
    expect(start.ticket).not.toBe(recordAgentDispatch.mock.calls[0][0]);

    const got: unknown[] = [];
    replacement.on('message', data => got.push((JSON.parse(data.toString()) as { id?: number }).id));
    browser.send(batch(3));
    await tick();
    expect(got).toEqual([]); // not before it is ready
    ready(replacement);
    await tick();
    expect(got).toEqual([2, 3]);
  });

  it('acknowledges nothing and says so when no agent gets ready', async () => {
    const { browser } = await connect();
    const acks: unknown[] = [];
    browser.on('message', data => acks.push(ofType('ack')(JSON.parse(data.toString()) as Record<string, unknown>)));
    const relay = relays[0] as unknown as { dialAttempts: number };
    relay.dialAttempts = 4; // the waits between attempts are not under test
    const error = next(browser, ofType('error'));
    const code = closed(browser);
    browser.send(batch(1));
    agentServer.on('connection', ws => ws.once('message', () => ws.close())); // /session refused
    agentSockets[0].close();
    await agentAt(1);
    expect(await error).toEqual({ type: 'error', code: 'agent_unavailable' });
    expect(await code).toBe(1013);
    expect(acks.filter(Boolean)).toEqual([]);
  }, 20_000);

  it('hands a stop, and the last words before it, to the agent that takes over', async () => {
    const { browser, agent } = await connect();
    ready(agent);
    browser.send(batch(1));
    browser.send(JSON.stringify({ type: 'stop' }));
    await next(agent, ofType('stop'));
    agent.close(); // its pod is leaving: no `done`
    const { agent: replacement } = await agentAt(1);
    const got: unknown[] = [];
    replacement.on('message', data => got.push((JSON.parse(data.toString()) as { type: string }).type));
    ready(replacement);
    await tick();
    expect(got).toEqual(['frames', 'stop']);
    const ended = next(browser, ofType('ended'));
    replacement.send(JSON.stringify({ type: 'done' }));
    await ended;
  });

  it('does not call a recording stored when no agent finished it', async () => {
    const { browser } = await connect();
    const last = next(browser, m => (m.type === 'error' || m.type === 'ended' ? m : undefined));
    browser.send(JSON.stringify({ type: 'stop' }));
    await next(browser, ofType('stopping'));
    (relays[0] as unknown as { end(reason: string): void }).end('agent_unreachable');
    expect(await last).toEqual({ type: 'error', code: 'transcript_unconfirmed' });
  });

  it('replaces an agent that stops answering pings', async () => {
    const { agent } = await connect();
    ready(agent);
    await tick();
    const relay = relays[0] as unknown as { agentAlive: boolean; checkAlive(): void };
    relay.agentAlive = false; // the last ping went unanswered
    relay.checkAlive();
    await agentAt(1);
  });

  it('leaves the recording to a newer connection, on any pod', async () => {
    const { browser } = await connect();
    const code = closed(browser);
    scribeStreamConnection.mockResolvedValueOnce(8);
    (relays[0] as unknown as { checkAlive(): void }).checkAlive();
    expect(await code).toBe(4001);
    expect(finishRecording).not.toHaveBeenCalled();
  });
});

describe('who may stream', () => {
  const recording = {
    id: 'row-1',
    callType: 'HEADLESS',
    createdByUserId: 'user-1',
    workspaceId: 'ws-1',
    status: 'ACTIVE',
    metadata: { transport: 'socket', intent: { agentName: 'canary' } },
  };
  let server: Server;
  let sockets: WebSocket[];

  beforeEach(async () => {
    jest.clearAllMocks();
    sockets = [];
    authenticateUpgrade.mockResolvedValue({ userId: 'user-1', workspaceId: 'ws-1' });
    findRecording.mockResolvedValue(recording);
    activateRecording.mockResolvedValue('rejoined');
    nextScribeStreamConnection.mockResolvedValue(1);
    scribeStreamConnection.mockResolvedValue(1);
    transcriptionAgentUrl.mockResolvedValue(null);
    server = createServer();
    attachScribeStreamHandler(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });
  afterEach(async () => {
    for (const ws of sockets) ws.terminate();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  /** What a browser that connects gets first: a message's type, or a close code. */
  function first(callId = 'rec-1'): Promise<unknown> {
    const port = (server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}${scribeStreamPath(callId)}?workspaceId=ws-1`);
    sockets.push(ws);
    return new Promise(resolve => {
      ws.once('message', data => resolve((JSON.parse(data.toString()) as { type: string }).type));
      ws.once('close', resolve);
    });
  }

  it('accepts the recorder, in the workspace the tab names, on the agent resolved for them', async () => {
    expect(await first()).toBe('open');
    expect(authenticateUpgrade).toHaveBeenCalledWith(expect.anything(), scribeStreamPath('rec-1'), 'ws-1');
    expect(transcriptionAgentUrl).toHaveBeenCalledWith('canary');
  });

  it.each([
    ['a signed-out user', () => authenticateUpgrade.mockResolvedValue(null), 4401],
    ['no such recording', () => findRecording.mockResolvedValue(null), 4404],
    ['another user', () => findRecording.mockResolvedValue({ ...recording, createdByUserId: 'user-2' }), 4404],
    ['another workspace', () => findRecording.mockResolvedValue({ ...recording, workspaceId: 'ws-2' }), 4404],
    ['a recording in a room', () => findRecording.mockResolvedValue({ ...recording, metadata: {} }), 4404],
    ['a recording that is over', () => findRecording.mockResolvedValue({ ...recording, status: 'ENDED' }), 4409],
    ['a failed activation', () => activateRecording.mockResolvedValue('failed'), 1011],
  ])('refuses %s with a code the browser can read', async (_name, given, code) => {
    given();
    expect(await first()).toBe(code);
  });

  it('limits how many recordings one user streams', async () => {
    for (const id of ['a', 'b', 'c']) expect(await first(id)).toBe('open');
    expect(await first('d')).toBe(4429);
    expect(await first('a')).toBe('open'); // a reconnect takes no further place
  });

  it('counts connections opened together, and gives back the place of a refused one', async () => {
    activateRecording.mockResolvedValue('failed');
    expect(await first('x')).toBe(1011);
    activateRecording.mockResolvedValue('rejoined');
    const got = await Promise.all(['a', 'b', 'c', 'd', 'e'].map(id => first(id)));
    expect(got.filter(g => g === 'open')).toHaveLength(3);
    expect(got.filter(g => g === 4429)).toHaveLength(2);
  });
});
