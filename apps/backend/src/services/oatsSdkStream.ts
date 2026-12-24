import { readFile } from 'fs/promises';
import type { TranscribeStreamEvent } from '@juspay/neurolink';
import { pcm16ToWav } from '@/utils/wav';
import { AudioQueue } from './audioQueue';
import { transcribe, transcribeStream } from './neurolinkSpeech';
import { parseDiarizedTurns, type SpeakerTurn } from './oatsNeurolink';
import type { DeepgramResult, DeepgramStream, DeepgramStreamHandlers } from './oatsDeepgramStream';
import type { SpeechSettings } from './speechFlags';

// The NeuroLink SDK as the engine of an Oats recording (routes/oatsStream.ts), in this process
// and not through NeuroLink's voice server. The two parts are the same: lines without speakers
// while recording, then the whole recording again to tell the speakers apart.

const SAMPLE_RATE = 16_000;
const LABEL_TIMEOUT_MS = 5 * 60 * 1000;

const correctionOf = ({ decide, strictMeaning }: SpeechSettings) => ({
  enabled: true,
  punctuate: true,
  guard: decide ? ('decide' as const) : ('none' as const),
  transliterate: 'latin' as const,
  // The SDK's next release's; 13.35.0 ignores it.
  strictMeaning,
});

/** The engine to ask when the first one fails or hears nothing. */
const fallbackOf = ({ engine, fallbackEngine }: SpeechSettings) =>
  fallbackEngine && fallbackEngine !== engine ? { fallback: { provider: fallbackEngine, when: ['empty' as const, 'error' as const] } } : {};

/** A finished line or its corrected text; null for every other event. */
export function resultOf(event: TranscribeStreamEvent): DeepgramResult | null {
  if (event.type !== 'final' && event.type !== 'corrected') return null;
  const text = event.text.trim();
  if (!text) return null;
  const { startTime = 0, endTime = 0 } = event.type === 'final' ? event.segment : {};
  return {
    isFinal: true,
    text,
    startMs: Math.round(startTime * 1000),
    endMs: Math.round(endTime * 1000),
    speaker: null,
    utterance: event.utterance,
    ...(event.type === 'corrected' && { corrected: true }),
  };
}

/** The live stream, with the shape of the Deepgram one. */
export function openSdkStream(settings: SpeechSettings, handlers: DeepgramStreamHandlers): DeepgramStream {
  const audio = new AudioQueue();
  const stopped = new AbortController();
  let finishing = false;

  const run = async (): Promise<void> => {
    let failed = false;
    try {
      const events = transcribeStream({
        audio,
        provider: settings.engine,
        ...fallbackOf(settings),
        streaming: { sampleRate: SAMPLE_RATE, endSilenceMs: 900 },
        routing: { probe: false },
        correction: { ...correctionOf(settings), rewrite: false },
        abortSignal: stopped.signal,
      });
      handlers.onOpen();
      for await (const event of events) {
        if (event.type === 'error') {
          if (event.recoverable) continue;
          failed = true;
          handlers.onError(new Error(event.code ?? 'Transcription failed'));
          break;
        }
        const result = resultOf(event);
        if (result) handlers.onResult(result);
      }
    } catch (error) {
      failed = true;
      if (!stopped.signal.aborted) handlers.onError(error instanceof Error ? error : new Error(String(error)));
    }
    handlers.onClose(finishing && !failed);
  };
  // After the caller has the stream: its handlers may use it.
  setImmediate(() => void run());

  return {
    sendAudio: (chunk) => audio.push(chunk),
    finish: () => {
      finishing = true;
      audio.end();
    },
    close: () => {
      finishing = true;
      audio.end();
      stopped.abort();
    },
  };
}

/** Who said what in a finished recording (PCM16 LE mono 16 kHz). Empty when no engine can tell. */
export async function diarizeWithSdk(settings: SpeechSettings, pcmPath: string): Promise<SpeakerTurn[]> {
  const { diarizeEngine, rewriteModel } = settings;
  if (!diarizeEngine) return [];
  const result = await transcribe({
    audio: pcm16ToWav(await readFile(pcmPath), SAMPLE_RATE),
    provider: diarizeEngine,
    diarization: true,
    // The rewrite is what turns a line in Devanagari into Latin letters, the live lines' script.
    correction: { ...correctionOf(settings), rewrite: rewriteModel ? { provider: 'litellm', model: rewriteModel, mode: 'auto' } : false },
    abortSignal: AbortSignal.timeout(LABEL_TIMEOUT_MS),
    timeoutMs: LABEL_TIMEOUT_MS,
  });
  return parseDiarizedTurns({ segments: result.segments ?? [] });
}
