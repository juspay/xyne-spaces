import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';

const service = { url: '', apiKey: 'voice-key' };
jest.mock('@/config/env', () => ({ config: { oatsApp: { voiceId: service } } }));
const logged: unknown[] = [];
const log = (...given: unknown[]) => logged.push(given);
jest.mock('@/utils/logger', () => ({ logger: { info: log, warn: log, error: log } }));

import { confirmVoice, LiveVoiceNames, nameSpeakers, type SpeakerEvent } from './voiceNames';

interface Asked {
  path: string;
  key?: string;
  body: Record<string, unknown>;
}
const asked: Asked[] = [];
let answer: (asked: Asked) => { status?: number; body: unknown };
let server: Server;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const one = { path: req.url!, key: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown> };
    asked.push(one);
    const { status = 200, body } = answer(one);
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  service.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => {
  asked.length = 0;
  logged.length = 0;
});

const people = { owner: 'user-1', expected: ['Priya'], exclude: ['Asha'] };
const turns = [{ speaker: 's1', start: 0, end: 4 }];
const until = async (done: () => boolean) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
};

describe('the speakers of a recording', () => {
  it('are named by the voice service', async () => {
    answer = () => ({
      body: {
        speakers: [
          { speaker: 's1', decision: 'sure', name: 'Priya', voice: 'voice-0001', score: 0.9 },
          { speaker: 's2', decision: 'unknown', name: 'Nobody' },
          { speaker: 's3', decision: 'ask' },
        ],
      },
    });
    expect(await nameSpeakers(Buffer.from('audio'), turns, people)).toEqual([
      { speaker: 's1', decision: 'sure', name: 'Priya', voice: 'voice-0001' },
      { speaker: 's2', decision: 'unknown', voice: undefined },
      { speaker: 's3', decision: 'unknown', voice: undefined },
    ]);
    expect(asked).toEqual([
      { path: '/v1/match', key: 'Bearer voice-key', body: { audio: Buffer.from('audio').toString('base64'), turns, ...people } },
    ]);
  });

  it('have no names when the service fails, and the log no words of it', async () => {
    for (const bad of [{ status: 500, body: { error: 'Priya' } }, { body: { speakers: 'Priya' } }]) {
      answer = () => bad;
      expect(await nameSpeakers(Buffer.from('audio'), turns, people)).toEqual([]);
    }
    expect(logged).toHaveLength(2);
    expect(JSON.stringify(logged)).not.toContain('Priya');
  });

  it('are not asked about without a turn', async () => {
    expect(await nameSpeakers(Buffer.from('audio'), [], people)).toEqual([]);
    expect(asked).toEqual([]);
  });
});

it('a user’s answer about a voice reaches the service', async () => {
  answer = () => ({ body: { ok: true } });
  const given = { owner: 'user-1', voice: 'voice-0001', answer: 'renamed' as const, name: 'Priya' };
  expect(await confirmVoice(given)).toBe(true);
  expect(asked[0]).toMatchObject({ path: '/v1/confirm', body: given });
  answer = () => ({ status: 503, body: {} });
  expect(await confirmVoice(given)).toBe(false);
});

describe('a live call', () => {
  const second = (value: number) => Buffer.alloc(32_000, value);

  it('has each utterance’s own audio matched, in order, and says goodbye', async () => {
    answer = ({ body }) => ({
      body: { events: body.end ? [] : [{ utterance: body.utterance, speaker: 's1', decision: 'ask', name: 'Priya', voice: 'voice-0001' }] },
    });
    const events: SpeakerEvent[] = [];
    const names = new LiveVoiceNames(people, (event) => events.push(event));
    for (let i = 0; i < 100; i += 1) names.heard(second(i));
    names.ended(1, 50, 52);
    names.ended(2, 97, 99);
    names.ended(3, 1, 5); // no longer kept
    names.ended(4, 98, 98.1); // too short
    await until(() => events.length === 2);
    expect(events[0]).toEqual({ type: 'speaker', utterance: 1, speaker: 's1', decision: 'ask', name: 'Priya', voice: 'voice-0001' });
    const heard = Buffer.from(asked[0]!.body.audio as string, 'base64');
    expect(heard).toHaveLength(2.3 * 32_000);
    expect([heard[0], heard[32_000], heard.at(-1)]).toEqual([49, 50, 52]);
    names.close();
    await until(() => asked.length === 3);
    expect(asked[2]!.body).toEqual({ session: asked[0]!.body.session, end: true });
  });

  it('leaves utterances unnamed rather than fall behind', async () => {
    let release = () => {};
    answer = () => ({ body: { events: [] } });
    const names = new LiveVoiceNames(people, () => release());
    names.heard(second(1));
    names.heard(second(2));
    for (let utterance = 1; utterance <= 9; utterance += 1) names.ended(utterance, 0, 2);
    await until(() => asked.length === 4);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).toHaveLength(4);
    release = () => undefined;
    names.close();
  });
});
