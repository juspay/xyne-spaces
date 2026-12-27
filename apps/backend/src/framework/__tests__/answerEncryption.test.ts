import type { Request } from 'express';

// @xyne/shared ships ESM, which jest cannot load: its ciphertext check as it reads values
// (field-decrypt.ts: a base64 tail of at least 40 characters, the IV and tag).
jest.mock('@xyne/shared', () => ({
  isCiphertextValue: (value: unknown) =>
    typeof value === 'string' &&
    (/^ENC:v\d+\|[A-Za-z0-9_-]+\|([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1]?.length ?? 0) >= 40,
}));
jest.mock('@/config/env', () => ({ config: { enc: { enableDbEncryption: true } } }));
// The encryption service: each stored value re-encrypted to the caller's transit key.
const transformResponse = jest.fn();
jest.mock('@/services/encryption', () => ({
  getEncryptionProvider: () => ({ transformResponse }),
}));
jest.mock('@/middleware/decryptionMiddleware', () => ({
  transitCaller: () => ({ keyId: 'tk-7' }),
  hasTransitCaller: () => true,
  markAnswerTransformed: jest.fn(),
}));
const recordApiAnswer = jest.fn();
jest.mock('@/services/otel/apiMetrics', () => ({
  recordApiAnswer: (result: unknown) => recordApiAnswer(result),
}));

import { answerForCaller, framesForCaller } from '../answerEncryption';

const tail = (text: string) =>
  Buffer.concat([Buffer.alloc(28), Buffer.from(text)]).toString('base64');
const stored = (text: string) => `ENC:v1|dek-1|${tail(text)}`;
const forCaller = (text: string) => `ENC:v1|tk-7|${tail(text)}`;
const toCaller = (value: unknown): unknown => {
  if (typeof value === 'string')
    return value.startsWith('ENC:v1|dek-1|') ? value.replace('|dek-1|', '|tk-7|') : value;
  if (Array.isArray(value)) return value.map(toCaller);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, toCaller(inner)]));
  return value;
};

const req = { user: { workspaceId: 'ws1' } } as unknown as Request;

async function sent(frames: string[]): Promise<string[]> {
  async function* source() {
    yield* frames;
  }
  const out: string[] = [];
  for await (const frame of framesForCaller(req, source())) out.push(frame);
  return out;
}

beforeEach(() => {
  transformResponse.mockReset();
  transformResponse.mockImplementation(async (body: unknown) => ({ body: toCaller(body) }));
  recordApiAnswer.mockReset();
});

describe('framesForCaller', () => {
  it("re-encrypts a frame's stored values for the caller, keeping its other lines", async () => {
    const out = await sent([
      `event: delta\nid: 3\ndata: ${JSON.stringify({ text: stored('hi'), n: 1 })}\n\n`,
    ]);
    expect(out).toEqual([
      `event: delta\nid: 3\ndata: ${JSON.stringify({ text: forCaller('hi'), n: 1 })}\n\n`,
    ]);
    expect(transformResponse).toHaveBeenCalledWith(
      { text: stored('hi'), n: 1 },
      { keyId: 'tk-7' },
      'ws1'
    );
  });

  it('joins data split over several lines, as an event stream reads it', async () => {
    const out = await sent([`data: {"text":\ndata: "${stored('split')}"}\n\n`]);
    expect(out).toEqual([`data: ${JSON.stringify({ text: forCaller('split') })}\n\n`]);
  });

  it('sends a frame with no stored value as it is, without a call', async () => {
    const frame = `data: ${JSON.stringify({ text: 'plain' })}\n\n`;
    await expect(sent([frame, ': keep-alive\n\n'])).resolves.toEqual([frame, ': keep-alive\n\n']);
    expect(transformResponse).not.toHaveBeenCalled();
  });

  it('ends the stream rather than send stored ciphertext that is not in JSON data', async () => {
    await expect(sent([`data: plain ${stored('raw')}\n\n`])).rejects.toThrow(/outside JSON data/);
    expect(recordApiAnswer).toHaveBeenCalledWith('error');
  });

  it('counts the stream once, not once per frame', async () => {
    await sent([
      `data: ${JSON.stringify({ a: stored('1') })}\n\n`,
      `data: ${JSON.stringify({ b: stored('2') })}\n\n`,
      'data: {}\n\n',
    ]);
    expect(recordApiAnswer).toHaveBeenCalledTimes(1);
    expect(recordApiAnswer).toHaveBeenCalledWith('converted');
  });
});

describe('answerForCaller: JSON kept as text', () => {
  it('converts the stored values inside the text and keeps the rest of it exactly, numbers and spacing too', async () => {
    const bodyText = `{ "id": 12345678901234567890, "note": "${stored('a')}",\n  "inner": "{\\"t\\":\\"${stored('b')}\\"}" }`;
    const answer = await answerForCaller(req, { bodyText, status: 200 }, 'ws1');
    expect(answer).toEqual({
      kind: 'converted',
      body: {
        bodyText: bodyText
          .replace(stored('a'), forCaller('a'))
          .replace(stored('b'), forCaller('b')),
        status: 200,
      },
    });
  });

  it('leaves text that only mentions ciphertext as it is', async () => {
    const answer = await answerForCaller(req, { bodyText: '{"note":"ENC:v1|dek-1|short"}' }, 'ws1');
    expect(answer).toEqual({ kind: 'as-is', body: { bodyText: '{"note":"ENC:v1|dek-1|short"}' } });
    expect(transformResponse).not.toHaveBeenCalled();
  });
});
