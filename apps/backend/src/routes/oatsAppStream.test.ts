import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import WebSocket from 'ws';
import type { TranscribeStreamOptions } from '@juspay/neurolink';

const user = { current: { id: 'user-1' } as { id: string } | null };
const engine = { run: undefined as unknown as (options: TranscribeStreamOptions) => AsyncGenerator<object> };
const rememberLanguage = jest.fn();

jest.mock('@/config/env', () => {
  const { config } = jest.requireActual<typeof import('@/config/env')>('@/config/env');
  return { config: { ...config, oatsApp: { ...config.oatsApp, enabled: true } } };
});
const login = { live: true };
jest.mock('@/bypassAcl/sdkSsoServices', () => ({ isLoginLive: async () => login.live }));
jest.mock('@/middleware/oatsAuth', () => ({ authenticateOatsAppUpgrade: async () => user.current }));
jest.mock('@/services/oatsApp/oatsLanguages', () => ({
  rememberLanguage: (...given: unknown[]) => rememberLanguage(...given),
  expectedLanguages: async () => undefined,
}));
const flags = { enabled: true, captions: true, voices: false };
const voiceNames: { people: object; heard: number; ended: unknown[] }[] = [];
jest.mock('@/services/oatsApp/voiceNames', () => ({
  LiveVoiceNames: class {
    private readonly seen: { people: object; heard: number; ended: unknown[] };
    constructor(
      people: object,
      private readonly emit: (event: object) => void,
    ) {
      this.seen = { people, heard: 0, ended: [] };
      voiceNames.push(this.seen);
    }
    heard = (frame: Buffer) => (this.seen.heard += frame.length);
    ended = (...given: unknown[]) => {
      this.seen.ended.push(given);
      this.emit({ type: 'speaker', utterance: given[0], speaker: 's1', decision: 'sure', name: 'Priya' });
    };
    close = () => undefined;
  },
}));
jest.mock('@/services/speechFlags', () => ({
  isOatsAppEnabled: async () => flags.enabled,
  areOatsAppCaptionsEnabled: async () => flags.captions,
  areVoiceNamesEnabled: async () => flags.voices,
  isLanguageLearningEnabled: async () => true,
  speechSettings: async () => ({ engine: 'main', diarizeEngine: '', rewriteModel: 'text-model', decide: false, sentencePass: false }),
}));
jest.mock('@/services/neurolinkSpeech', () => ({
  engineNamed: () => undefined,
  transcribeStream: (options: TranscribeStreamOptions) => engine.run(options),
}));

import { attachOatsAppStreamHandler } from './oatsAppStream';

let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer();
  attachOatsAppStreamHandler(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/oats/v1/audio/transcriptions/stream`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => {
  user.current = { id: 'user-1' };
  rememberLanguage.mockReset();
});

interface Session {
  ws: WebSocket;
  events: Record<string, unknown>[];
  closed: Promise<number>;
}
async function connect(): Promise<Session> {
  const ws = new WebSocket(url);
  const events: Record<string, unknown>[] = [];
  ws.on('message', (data) => events.push(JSON.parse(data.toString()) as Record<string, unknown>));
  const closed = new Promise<number>((resolve) => ws.on('close', resolve));
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  return { ws, events, closed };
}

const final = { type: 'final', utterance: 1, text: 'one two three four', language: 'en', segment: { startTime: 1, endTime: 4 }, engine: 'main' };

describe('the Xyne Oats live socket', () => {
  it('hears the audio, sends the events and ends normally', async () => {
    let bytes = 0;
    engine.run = async function* ({ audio, streaming, abortSignal }) {
      expect(streaming).toMatchObject({ sampleRate: 24000, endSilenceMs: 900 });
      expect(abortSignal?.aborted).toBe(false);
      for await (const frame of audio) bytes += frame.length;
      yield final;
    };
    const { ws, events, closed } = await connect();
    ws.send(JSON.stringify({ channel: 'you', streaming: { sampleRate: 24000, endSilenceMs: 900 } }));
    ws.send(Buffer.alloc(640));
    ws.send(Buffer.alloc(320));
    ws.send(JSON.stringify({ type: 'end' }));
    expect(await closed).toBe(1000);
    expect(bytes).toBe(960);
    expect(events).toEqual([final]);
    expect(rememberLanguage).toHaveBeenCalledWith('user-1', expect.objectContaining({ language: 'en', seconds: 3 }));
  });

  it('ends soon after a sign-out, or once the flag is off', async () => {
    engine.run = async function* ({ audio }) {
      for await (const _frame of audio) yield final;
    };
    const every = jest.spyOn(global, 'setInterval');
    for (const end of [() => (login.live = false), () => (flags.enabled = false), undefined]) {
      every.mockClear();
      const { ws, events, closed } = await connect();
      const recheck = every.mock.calls.find(([, ms]) => ms === 60_000)![0] as () => void;
      ws.send(JSON.stringify({ channel: 'you' }));
      end?.();
      recheck();
      if (!end) ws.send(JSON.stringify({ type: 'end' }));
      expect(await closed).toBe(end ? 1008 : 1000);
      expect(events.some(({ message }) => message === 'Signed out')).toBe(Boolean(end));
      login.live = flags.enabled = true;
    }
    every.mockRestore();
  });

  it('names the speakers of a call, for who has that', async () => {
    engine.run = async function* ({ audio }) {
      for await (const _frame of audio);
      yield { type: 'reread', pass: 'short', utterances: [1], seconds: 1, engine: 'main' };
      yield final;
    };
    const call = async (config: object) => {
      voiceNames.length = 0;
      const { ws, events, closed } = await connect();
      ws.send(JSON.stringify(config));
      ws.send(Buffer.alloc(640));
      ws.send(JSON.stringify({ type: 'end' }));
      await closed;
      return events.map(({ type }) => type);
    };
    user.current = { id: 'user-1', name: 'Asha' } as never;
    const theirs = { channel: 'others', names: ['Priya'], call: { title: 'Weekly' } };
    expect(await call(theirs)).toEqual(['final']);
    flags.voices = true;
    expect(await call(theirs)).toEqual(['final', 'speaker']);
    expect(voiceNames).toEqual([{ people: { owner: 'user-1', expected: ['Priya', 'Weekly'], exclude: ['Asha'] }, heard: 640, ended: [[1, 1, 4]] }]);
    expect(await call({ ...theirs, voices: false })).toEqual(['final']);
    expect(await call({ channel: 'dictation' })).toEqual(['final']);
    flags.voices = false;
  });

  it('changes the captions while it runs', async () => {
    const seen: (readonly string[])[] = [];
    engine.run = async function* ({ audio, output }) {
      const languages = output!.languages as { current(): readonly string[] };
      seen.push(languages.current());
      for await (const _frame of audio) seen.push(languages.current());
      yield final;
    };
    const { ws, closed } = await connect();
    ws.send(JSON.stringify({ channel: 'others', output: { languages: ['en'] } }));
    while (seen.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    ws.send(JSON.stringify({ type: 'output', languages: ['hi', 'fr'] }));
    ws.send(Buffer.alloc(2));
    ws.send(JSON.stringify({ type: 'end' }));
    await closed;
    expect(seen).toEqual([['en'], ['hi', 'fr']]);
    expect(rememberLanguage).not.toHaveBeenCalled();
  });

  it('has no captions where the flag is off', async () => {
    let options: TranscribeStreamOptions | undefined;
    engine.run = async function* (given) {
      options = given;
      yield final;
    };
    flags.captions = false;
    const { ws, closed } = await connect();
    ws.send(JSON.stringify({ channel: 'others', output: { languages: ['en'] } }));
    await closed;
    flags.captions = true;
    expect(options).toBeDefined();
    expect(options).not.toHaveProperty('output');
  });

  it('refuses who does not have the app, without ending their sign-in', async () => {
    flags.enabled = false;
    await expect(connect()).rejects.toThrow('403');
    flags.enabled = true;
  });

  it('stops the engine when the app goes away', async () => {
    let signal: AbortSignal | undefined;
    const stopped = new Promise<void>((resolve) => {
      engine.run = async function* ({ audio, abortSignal }) {
        signal = abortSignal;
        for await (const _frame of audio);
        resolve();
        yield final;
      };
    });
    const { ws } = await connect();
    ws.send('{}');
    await new Promise((resolve) => setTimeout(resolve, 50));
    ws.terminate();
    await stopped;
    expect(signal?.aborted).toBe(true);
  });

  it('says that it failed, never why', async () => {
    engine.run = async function* () {
      yield { type: 'error', message: 'https://key@engine.internal refused', recoverable: true };
      throw new Error('https://key@engine.internal is down');
    };
    const { ws, events, closed } = await connect();
    ws.send('{}');
    expect(await closed).toBe(1011);
    expect(events).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('engine.internal');
  });

  it('refuses audio before the config for good', async () => {
    const { ws, closed } = await connect();
    ws.send(Buffer.alloc(2));
    expect(await closed).toBe(1008);
  });

  it('refuses a stranger, and a fifth session', async () => {
    engine.run = async function* ({ audio }) {
      for await (const _frame of audio);
    };
    const four = await Promise.all([connect(), connect(), connect(), connect()]);
    await expect(connect()).rejects.toThrow('503');
    four.forEach(({ ws }) => ws.close());
    await Promise.all(four.map(({ closed }) => closed));
    user.current = null;
    await expect(connect()).rejects.toThrow('401');
  });
});
