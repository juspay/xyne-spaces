import { AsyncLocalStorage } from 'async_hooks';
import { context, ROOT_CONTEXT, type Context, type ContextManager } from '@opentelemetry/api';
import { isTracingSuppressed } from '@opentelemetry/core';

const suppressed: Record<string, boolean[]> = {};
const note = (call: string) => (suppressed[call] ??= []).push(isTracingSuppressed(context.active()));
const clientOptions: Record<string, unknown>[] = [];
const decided: object[] = [];
const clients: { decide(options: object): Promise<void> }[] = [];

jest.mock('@/config/env', () => ({
  config: {
    neurolinkSpeech: { endpoints: { main: { baseURL: 'http://stt.example' } }, provider: 'main', diarizeProvider: '', rewriteModel: 'text-model' },
    jev: { apiKey: 'jev-key', url: 'https://jev.example/v1/systemone', urlIsExplicit: false, model: 'jev-test' },
    litellm: { baseUrl: 'http://llm.example', apiKey: 'llm-key' },
    env: 'test',
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@juspay/neurolink', () => ({
  NeuroLink: class {
    constructor(options: Record<string, unknown>) {
      clientOptions.push(options);
      clients.push(this);
    }
    async transcribe() {
      note('transcribe');
      await Promise.resolve();
      note('transcribe');
      return { text: 'heard' };
    }
    async *transcribeStream() {
      try {
        note('stream');
        yield { type: 'interim' };
        await Promise.resolve();
        note('stream');
        yield { type: 'final' };
      } finally {
        note('stream end');
      }
    }
    async decide(options: object) {
      decided.push(options);
    }
    async generate() {
      note('generate');
      return { content: 'written' };
    }
  },
}));

import { engineNamed, generateText, speechCapabilities, transcribe, transcribeStream } from './neurolinkSpeech';

const active = new AsyncLocalStorage<Context>();
const manager: ContextManager = {
  active: () => active.getStore() ?? ROOT_CONTEXT,
  with: (ctx, fn, self, ...args) => active.run(ctx, () => fn.call(self as never, ...args)),
  bind: (_ctx, target) => target,
  enable: () => manager,
  disable: () => manager,
};
beforeAll(() => context.setGlobalContextManager(manager));
afterAll(() => context.disable());

describe('speech with the NeuroLink SDK', () => {
  it('writes no trace spans, which would carry what was said', async () => {
    await transcribe({ audio: Buffer.alloc(2) });
    await generateText({ model: 'text-model', prompt: 'p', maxTokens: 1, timeoutMs: 1 });
    for await (const event of transcribeStream({ audio: [] as never })) {
      expect(isTracingSuppressed(context.active())).toBe(false);
      if ((event.type as string) === 'final') break;
    }
    expect(suppressed).toEqual({ transcribe: [true, true], generate: [true], stream: [true, true], 'stream end': [true] });
  });

  it('is one client, with the credentials it is given and no others', () => {
    expect(clientOptions).toHaveLength(1);
    expect(clientOptions[0]).toMatchObject({ strictCredentials: true, credentials: { stt: { endpoints: { main: {} } } } });
  });

  it('sends nothing to a decision service nobody named', () => {
    expect(speechCapabilities).toEqual({ decide: false, text: true });
    expect(clientOptions[0].credentials).not.toHaveProperty('typesafe');
  });

  it('decides with the configured model', async () => {
    await clients[0].decide({ state: 's' });
    expect(decided).toEqual([{ model: 'jev-test', state: 's' }]);
  });

  it('knows its engines by name', () => {
    expect(engineNamed(' MAIN ')).toBe('main');
    expect(engineNamed('constructor')).toBeUndefined();
    expect(engineNamed(undefined)).toBeUndefined();
  });
});
