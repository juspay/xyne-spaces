import WebSocket from 'ws';
import { z } from 'zod';

// Deepgram's live transcription socket for an Oats recording (routes/oatsStream.ts).
// Ported from xyne-oats (apps/api/src/modules/transcription/deepgram-stream.ts, deepgram-message.ts).

const LISTEN_URL = 'wss://api.deepgram.com/v1/listen';
const KEEP_ALIVE_MS = 8_000;
const SAMPLE_RATE = 16_000;
/** Audio queued while the Deepgram socket is still opening (~10 s of 16-bit PCM). */
const MAX_PENDING_BYTES = SAMPLE_RATE * 2 * 10;

const LISTEN_PARAMS = new URLSearchParams({
  model: 'nova-3',
  language: 'multi',
  encoding: 'linear16',
  sample_rate: String(SAMPLE_RATE),
  channels: '1',
  interim_results: 'true',
  punctuate: 'true',
  smart_format: 'true',
  diarize: 'true',
  endpointing: '300',
}).toString();

const resultSchema = z.object({
  type: z.literal('Results'),
  is_final: z.boolean(),
  start: z.number(),
  duration: z.number(),
  channel: z.object({
    alternatives: z
      .array(
        z.object({
          transcript: z.string(),
          words: z.array(z.object({ speaker: z.number().optional() }).loose()).default([]),
        }),
      )
      .min(1),
  }),
});

export interface DeepgramResult {
  isFinal: boolean;
  text: string;
  /** Relative to the start of this Deepgram connection. */
  startMs: number;
  endMs: number;
  /** Deepgram's speaker number, from 0. Null when it labelled no word. */
  speaker: number | null;
  /** NeuroLink only (services/oatsNeurolink.ts): the line's number on its stream. */
  utterance?: number;
  /** NeuroLink only: this is the corrected text of the line `utterance`, not a new line. */
  corrected?: true;
}

/** The speaker who said most of the words. Deepgram labels per word. */
function dominantSpeaker(words: { speaker?: number | undefined }[]): number | null {
  const counts = new Map<number, number>();
  for (const { speaker } of words) {
    if (speaker !== undefined) counts.set(speaker, (counts.get(speaker) ?? 0) + 1);
  }
  let best: number | null = null;
  let bestCount = 0;
  for (const [speaker, count] of counts) {
    if (count > bestCount) [best, bestCount] = [speaker, count];
  }
  return best;
}

/** A transcript result, or null for metadata, keep-alives and empty results. */
export function parseDeepgramMessage(raw: string): DeepgramResult | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = resultSchema.safeParse(json);
  if (!parsed.success) return null;
  const { is_final: isFinal, start, duration, channel } = parsed.data;
  const alternative = channel.alternatives[0];
  const text = alternative?.transcript.trim() ?? '';
  if (!alternative || !text) return null;
  return {
    isFinal,
    text,
    startMs: Math.round(start * 1000),
    endMs: Math.round((start + duration) * 1000),
    speaker: dominantSpeaker(alternative.words),
  };
}

export interface DeepgramStreamHandlers {
  /** Deepgram accepted the connection and is ready for audio. */
  onOpen: () => void;
  onResult: (result: DeepgramResult) => void;
  /** Deepgram closed. `expected` is true after `finish()`. */
  onClose: (expected: boolean) => void;
  onError: (error: Error) => void;
}

export interface DeepgramStream {
  sendAudio: (chunk: Buffer) => void;
  /** Asks Deepgram to flush remaining results, then close. */
  finish: () => void;
  close: () => void;
}

export function openDeepgramStream(apiKey: string, handlers: DeepgramStreamHandlers): DeepgramStream {
  const socket = new WebSocket(`${LISTEN_URL}?${LISTEN_PARAMS}`, {
    headers: { Authorization: `Token ${apiKey}` },
  });
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let finishing = false;
  const sendControl = (type: 'KeepAlive' | 'CloseStream'): void => socket.send(JSON.stringify({ type }));

  const keepAlive = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) sendControl('KeepAlive');
  }, KEEP_ALIVE_MS);

  socket.on('open', () => {
    for (const chunk of pending.splice(0)) socket.send(chunk);
    pendingBytes = 0;
    if (finishing) sendControl('CloseStream');
    else handlers.onOpen();
  });
  socket.on('message', (data, isBinary) => {
    if (isBinary) return;
    const result = parseDeepgramMessage(data.toString());
    if (result) handlers.onResult(result);
  });
  socket.on('error', error => handlers.onError(error));
  socket.on('close', () => {
    clearInterval(keepAlive);
    handlers.onClose(finishing);
  });

  return {
    sendAudio(chunk) {
      if (finishing) return;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(chunk);
      } else if (socket.readyState === WebSocket.CONNECTING) {
        if (pendingBytes + chunk.length > MAX_PENDING_BYTES) return;
        pending.push(chunk);
        pendingBytes += chunk.length;
      }
    },
    finish() {
      if (finishing) return;
      finishing = true;
      if (socket.readyState === WebSocket.OPEN) sendControl('CloseStream');
    },
    close() {
      clearInterval(keepAlive);
      socket.terminate();
    },
  };
}
