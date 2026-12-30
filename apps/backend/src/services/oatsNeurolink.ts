import WebSocket from 'ws';
import { execFile } from 'child_process';
import { openAsBlob } from 'fs';
import { rm } from 'fs/promises';
import { promisify } from 'util';
import { z } from 'zod';
import type { DeepgramResult, DeepgramStream, DeepgramStreamHandlers } from './oatsDeepgramStream';

// The NeuroLink voice server as the engine of an Oats recording (routes/oatsStream.ts), called
// with a service token (NeuroLink's service-to-service API contract). Two parts, as in the Vaani app:
// - live: WS /v1/audio/transcriptions/stream. It does not tell speakers apart.
// - after stop: the whole recording through POST /v1/audio/transcriptions with the diarizing
//   engine, whose turns replace the live lines.

export interface NeurolinkService {
  /** Base URL, https. */
  url: string;
  /** Service token (`nls~…`). Never logged. */
  token: string;
  /** The live stream's engine, a name from GET /api/agent/transcribe/providers. */
  provider: string;
}

const SAMPLE_RATE = 16_000;
/** Audio queued while the socket is still opening (~10 s of 16-bit PCM). */
const MAX_PENDING_BYTES = SAMPLE_RATE * 2 * 10;
const PING_MS = 8_000;
const DIARIZING_MODEL = 'spark-diarized';
/** The server's proxy gives up on an upload's answer after 100 s. */
const UPLOAD_TIMEOUT_MS = 120_000;
/** One upload covers at most this much audio (Vaani's piece length). */
export const MAX_DIARIZED_SECONDS = 20 * 60;

const seconds = z.number().optional();
const streamEventSchema = z.object({
  type: z.string(),
  utterance: z.number().default(0),
  text: z.string().default(''),
  segment: z.object({ startTime: seconds, endTime: seconds, start: seconds, end: seconds }).optional(),
  message: z.string().optional(),
  recoverable: z.boolean().optional(),
});

/**
 * A finished line (`final`), its corrected text (`corrected`, same `utterance`), or a fatal
 * error. Null for everything else: the contract says to ignore unknown events.
 */
export function parseNeurolinkEvent(raw: string): DeepgramResult | Error | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = streamEventSchema.safeParse(json);
  if (!parsed.success) return null;
  const { type, utterance, segment, message, recoverable } = parsed.data;
  if (type === 'error') return recoverable ? null : new Error(message ?? 'NeuroLink error');
  // ponytail: interims are dropped. They carry no times, and the page shows finished lines only.
  if (type !== 'final' && type !== 'corrected') return null;
  const text = parsed.data.text.trim();
  if (!text) return null;
  return {
    isFinal: true,
    text,
    startMs: Math.round((segment?.startTime ?? segment?.start ?? 0) * 1000),
    endMs: Math.round((segment?.endTime ?? segment?.end ?? 0) * 1000),
    speaker: null,
    utterance,
    ...(type === 'corrected' && { corrected: true }),
  };
}

/** The live stream, with the shape of the Deepgram one. */
export function openNeurolinkStream(
  service: NeurolinkService,
  requestId: string,
  handlers: DeepgramStreamHandlers,
): DeepgramStream {
  const socket = new WebSocket(`${service.url.replace(/^http/, 'ws')}/v1/audio/transcriptions/stream`, 'neurolink', {
    headers: { Authorization: `Bearer ${service.token}`, 'X-Request-ID': requestId, 'User-Agent': 'xyne-spaces-oats' },
  });
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let finishing = false;
  const sendEnd = (): void => socket.send(JSON.stringify({ type: 'end' }));

  // A paused recording sends no audio; pings keep proxies from dropping the quiet socket.
  const ping = setInterval(() => {
    if (socket.readyState === WebSocket.OPEN) socket.ping();
  }, PING_MS);

  socket.on('open', () => {
    // The config Vaani sends for a meeting: punctuated and corrected, never rewritten.
    socket.send(
      JSON.stringify({
        provider: service.provider,
        mode: 'live',
        streaming: { sampleRate: SAMPLE_RATE, endSilenceMs: 900 },
        fallback: { provider: 'spark', when: ['empty', 'error'] },
        correction: { enabled: true, punctuate: true, rewrite: false, transliterate: 'latin' },
      }),
    );
    for (const chunk of pending.splice(0)) socket.send(chunk);
    pendingBytes = 0;
    if (finishing) sendEnd();
    else handlers.onOpen();
  });
  socket.on('message', (data, isBinary) => {
    if (isBinary) return;
    const event = parseNeurolinkEvent(data.toString());
    if (event instanceof Error) handlers.onError(event);
    else if (event) handlers.onResult(event);
  });
  socket.on('error', error => handlers.onError(error));
  socket.on('close', code => {
    clearInterval(ping);
    handlers.onClose(finishing && code === 1000);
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
      if (socket.readyState === WebSocket.OPEN) sendEnd();
    },
    close() {
      clearInterval(ping);
      socket.terminate();
    },
  };
}

export interface SpeakerTurn {
  /** "Speaker 1" is whoever spoke first. */
  speaker: string;
  text: string;
  /** Seconds from the start of the recording's audio. */
  start: number;
}

const transcriptionSchema = z.object({
  segments: z
    .array(
      z.object({
        speaker: z.string().optional(),
        text: z.string().default(''),
        start: seconds,
        startTime: seconds,
      }),
    )
    .default([]),
});

/** The upload route's answer (OpenAI shape, or wrapped in `data`) as turns. Throws when it is neither. */
export function parseDiarizedTurns(body: unknown): SpeakerTurn[] {
  const wrapped = z.object({ data: z.unknown() }).safeParse(body);
  const { segments } = transcriptionSchema.parse(wrapped.success && wrapped.data.data ? wrapped.data.data : body);
  const names = new Map<string, string>();
  const turns: SpeakerTurn[] = [];
  for (const segment of segments.sort((a, b) => (a.start ?? a.startTime ?? 0) - (b.start ?? b.startTime ?? 0))) {
    const text = segment.text.trim();
    if (!text) continue;
    const label = segment.speaker ?? '';
    if (!names.has(label)) names.set(label, `Speaker ${names.size + 1}`);
    turns.push({ speaker: names.get(label)!, text, start: segment.start ?? segment.startTime ?? 0 });
  }
  return turns;
}

/**
 * Who said what in a finished recording: `pcmPath` (PCM16 LE mono 16 kHz) is encoded to AAC, as
 * Vaani sends it, and uploaded to the diarizing engine. Throws on any failure; nothing it
 * throws holds transcript text or the token.
 */
export async function diarizeRecording(service: NeurolinkService, pcmPath: string, requestId: string): Promise<SpeakerTurn[]> {
  const m4aPath = `${pcmPath}.m4a`;
  try {
    await promisify(execFile)('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1', '-i', pcmPath,
      '-c:a', 'aac', '-b:a', '32k', m4aPath,
    ]);
    const form = new FormData();
    form.set('model', DIARIZING_MODEL);
    form.set('diarize', '1');
    form.set('response_format', 'verbose_json');
    // No `rewrite=0`: the rewrite step is what turns this engine's Devanagari into Latin letters,
    // the script the live lines are in.
    form.set('correct', '1');
    form.set('file', await openAsBlob(m4aPath, { type: 'audio/mp4' }), 'recording.m4a');
    const response = await fetch(`${service.url}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${service.token}`, 'X-Request-ID': requestId, 'User-Agent': 'xyne-spaces-oats' },
      body: form,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`NeuroLink answered ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      // A JSON parse error can quote the body.
      throw new Error('NeuroLink answer is not JSON');
    }
    try {
      return parseDiarizedTurns(body);
    } catch {
      // A zod error can quote the body.
      throw new Error('NeuroLink answer has no readable segments');
    }
  } finally {
    await rm(m4aPath, { force: true });
  }
}
