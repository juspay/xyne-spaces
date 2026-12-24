import type { TranscribeStreamEvent, TranscribeStreamOptions } from '@juspay/neurolink';

const engine = { run: undefined as unknown as (options: TranscribeStreamOptions) => AsyncGenerator<object> };
jest.mock('./neurolinkSpeech', () => ({
  transcribeStream: (options: TranscribeStreamOptions) => engine.run(options),
  transcribe: jest.fn(),
}));

import { transcribe } from './neurolinkSpeech';
import { diarizeWithSdk, openSdkStream, resultOf } from './oatsSdkStream';

const settings = { engine: 'main', diarizeEngine: '', rewriteModel: 'text-model', decide: false };
const final = { type: 'final', utterance: 2, text: ' hello ', segment: { startTime: 1, endTime: 2.5 } };

/** Opens a stream and answers what its handlers were told, once it closes. */
function record(use: (stream: ReturnType<typeof openSdkStream>) => void) {
  const results: unknown[] = [];
  const errors: string[] = [];
  return new Promise<{ results: unknown[]; errors: string[]; expected: boolean }>((resolve) => {
    const stream = openSdkStream(settings, {
      onOpen: () => use(stream),
      onResult: (result) => results.push(result),
      onError: (error) => errors.push(error.message),
      onClose: (expected) => resolve({ results, errors, expected }),
    });
  });
}

describe('the SDK as the engine of an Oats recording', () => {
  it('turns finished and corrected lines into results', () => {
    expect(resultOf(final as TranscribeStreamEvent)).toMatchObject({
      isFinal: true,
      text: 'hello',
      startMs: 1000,
      endMs: 2500,
      utterance: 2,
      speaker: null,
    });
    expect(resultOf({ type: 'corrected', utterance: 2, text: 'Hello.' } as TranscribeStreamEvent)).toMatchObject({ corrected: true, text: 'Hello.' });
    expect(resultOf({ type: 'interim', utterance: 2, text: 'he' } as TranscribeStreamEvent)).toBeNull();
  });

  it('hears all audio before it closes as expected', async () => {
    let bytes = 0;
    engine.run = async function* ({ audio }) {
      for await (const frame of audio) bytes += frame.length;
      yield final;
    };
    const { results, expected } = await record((stream) => {
      stream.sendAudio(Buffer.alloc(640));
      stream.finish();
    });
    expect([bytes, results.length, expected]).toEqual([640, 1, true]);
  });

  it('closes unexpectedly when the engine stops or fails', async () => {
    engine.run = async function* () {
      yield { type: 'error', message: 'detail', code: 'STT_FAILED', recoverable: false };
    };
    expect(await record(() => undefined)).toEqual({ results: [], errors: ['STT_FAILED'], expected: false });
    engine.run = async function* () {};
    expect((await record(() => undefined)).expected).toBe(false);
  });

  it('labels no speakers without an engine that can', async () => {
    expect(await diarizeWithSdk(settings, '/no/such/file')).toEqual([]);
    expect(transcribe).not.toHaveBeenCalled();
  });
});
