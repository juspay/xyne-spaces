import { randomUUID } from 'crypto';
import { z } from 'zod';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

// Names for the speakers of a call, from a voice service the deployer runs (OATS_VOICE_ID_URL).
// docs/setup/oats-app-api.md describes what it answers. It holds the voices people agreed to have
// recognised; this server keeps none. Without the service, or when it is slow, speakers have no
// names and nothing else changes. Names and scores are never logged.

const MATCH_TIMEOUT_MS = 20_000;
const LIVE_TIMEOUT_MS = 6_000;
/** A larger recording is not sent: it travels as base64 in one request. */
const MAX_AUDIO_BYTES = 40 * 1024 * 1024;

const NAME_CHARS = 80;
const decision = z.enum(['sure', 'ask', 'unknown']);
const speakerSchema = z
  .object({
    speaker: z.string().max(100),
    decision,
    name: z.string().trim().min(1).optional().catch(undefined),
    /** What the app sends back when the user confirms the name. */
    voice: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,64}$/)
      .optional()
      .catch(undefined),
  })
  .transform(({ name, ...speaker }) =>
    name && speaker.decision !== 'unknown' ? { ...speaker, name: name.slice(0, NAME_CHARS) } : { ...speaker, decision: 'unknown' as const },
  );

export type NamedSpeaker = z.output<typeof speakerSchema>;

export interface Turn {
  speaker: string;
  start: number;
  end: number;
}

/** Who may be on this side of the call. */
export interface CallPeople {
  /** The signed-in user: voices they named themselves are matched too. */
  owner: string;
  /** Names, and call titles that may hold one. */
  expected: string[];
  /** Who cannot be: the microphone's owner, on the other side's track. */
  exclude: string[];
}

export const isVoiceServiceConfigured = Boolean(config.oatsApp.voiceId.url);

async function ask<T extends z.ZodType>(path: string, body: object, answer: T, timeoutMs: number): Promise<z.output<T> | undefined> {
  const { url, apiKey } = config.oatsApp.voiceId;
  if (!url) return undefined;
  try {
    const response = await fetch(`${url.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey && { Authorization: `Bearer ${apiKey}` }) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return answer.parse(await response.json());
    logger.warn('[OatsVoices] The voice service refused', { path, status: response.status });
  } catch (error) {
    logger.warn('[OatsVoices] The voice service did not answer', { path, error: error instanceof Error ? error.name : 'unknown' });
  }
  return undefined;
}

/** Who each speaker of a finished recording is; empty when the service cannot say. */
export async function nameSpeakers(audio: Buffer, turns: readonly Turn[], people: CallPeople): Promise<NamedSpeaker[]> {
  if (turns.length === 0 || audio.length > MAX_AUDIO_BYTES) return [];
  const answer = await ask(
    '/v1/match',
    { audio: audio.toString('base64'), turns, ...people },
    z.object({ speakers: z.array(speakerSchema) }),
    MATCH_TIMEOUT_MS,
  );
  return answer?.speakers ?? [];
}

/** Teaches the service a user's answer about a voice it asked about. False when it did not take it. */
export async function confirmVoice(answer: { owner: string; voice: string; answer: 'yes' | 'no' | 'renamed'; name?: string }): Promise<boolean> {
  return (await ask('/v1/confirm', answer, z.object({ ok: z.boolean() }), LIVE_TIMEOUT_MS))?.ok ?? false;
}

// ─── A live call ────────────────────────────────────────────────────────────────────────────

/** PCM16 mono at 16 kHz. */
const BYTES_PER_SECOND = 32_000;
/** Audio kept to cut an utterance from, once its end is known. */
const KEPT_BYTES = 90 * BYTES_PER_SECOND;
const LONGEST_UTTERANCE_SECONDS = 30;
const SHORTEST_BYTES = BYTES_PER_SECOND;
const MARGIN_SECONDS = 0.15;
/** Utterances waiting for the service; past it one stays without a name. */
const MAX_WAITING = 4;

const liveAnswer = z.object({ events: z.array(speakerSchema.and(z.object({ utterance: z.number().int() }))) });

export type SpeakerEvent = NamedSpeaker & { type: 'speaker'; utterance: number };

/** Names for one side of a live call. Nothing waits for it. */
export class LiveVoiceNames {
  private readonly session = randomUUID();
  private frames: Buffer[] = [];
  /** Where the kept audio begins in the stream, in bytes. */
  private begin = 0;
  private kept = 0;
  private waiting = 0;
  private asked = false;
  private closed = false;
  private last: Promise<void> = Promise.resolve();

  constructor(
    private readonly people: CallPeople,
    private readonly emit: (event: SpeakerEvent) => void,
  ) {}

  heard(frame: Buffer): void {
    if (this.closed || frame.length === 0) return;
    this.frames.push(frame);
    this.kept += frame.length;
    while (this.kept - (this.frames[0]?.length ?? 0) >= KEPT_BYTES) {
      const dropped = this.frames.shift()!.length;
      this.begin += dropped;
      this.kept -= dropped;
    }
  }

  /** Asks whose voice an utterance was, by its times in the stream. */
  ended(utterance: number, startSeconds: number, endSeconds: number): void {
    if (this.closed || this.waiting >= MAX_WAITING) return;
    const from = this.offset(Math.max(startSeconds - MARGIN_SECONDS, endSeconds - LONGEST_UTTERANCE_SECONDS));
    const to = this.offset(endSeconds + MARGIN_SECONDS);
    if (to - from < SHORTEST_BYTES) return;
    const audio = Buffer.concat(this.frames).subarray(from, to).toString('base64');
    this.waiting += 1;
    this.asked = true;
    // One at a time: the service follows a session's utterances in order.
    this.last = this.last.then(async () => {
      const answer = await ask('/v1/live', { session: this.session, utterance, audio, ...this.people }, liveAnswer, LIVE_TIMEOUT_MS);
      this.waiting -= 1;
      if (this.closed) return;
      for (const event of answer?.events ?? []) if (event.decision !== 'unknown') this.emit({ type: 'speaker', ...event });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.frames = [];
    if (this.asked) void ask('/v1/live', { session: this.session, end: true }, z.unknown(), LIVE_TIMEOUT_MS);
  }

  /** A time in the stream as a whole sample in the kept audio. */
  private offset(seconds: number): number {
    const at = Math.floor(seconds * (BYTES_PER_SECOND / 2)) * 2 - this.begin;
    return Math.min(Math.max(at, 0), this.kept);
  }
}
