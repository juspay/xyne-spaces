import { setTimeout as sleep } from 'node:timers/promises';
import { wavOf } from '../../audio';
import type { Call, Turn } from '../../turns';
import { transcribe } from './studio';

/** One turn of a call as text. */
export type Line = Turn & { text: string };

/** The text of a turn in which nothing was understood. Someone spoke, so it is not a silence. */
export const UNCLEAR = '(speech not understood)';
/** Kept around a turn, so its first and last words are whole. */
const EDGE_S = 0.2;
/** Now and then a turn comes back without words, and with them a moment later. */
const RETRY_WAITS_MS = [1_500, 4_000];
/** A silence this long is written into the transcript. */
const SILENCE_S = 5;

export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;

/**
 * The call as text, a line for each turn: each is transcribed on its own, from its speaker's own channel.
 * When one can't be, the turns still in line are not sent: they would hold up other calls for nothing.
 */
export async function transcriptOf({ turns, tracks, seconds }: Call): Promise<Line[]> {
  let failed = false;
  const lines = Promise.all(
    turns.map(async (turn) => {
      const track = tracks[turn.speaker === 'unknown' ? 'both' : turn.speaker];
      const clip = () => {
        if (failed) throw new Error('Another turn of the call could not be transcribed');
        return wavOf(track, Math.max(0, turn.start - EDGE_S), Math.min(seconds, turn.end + EDGE_S));
      };
      const listen = () => transcribe(clip);
      let text = await listen();
      for (const wait of RETRY_WAITS_MS) {
        if (text) break;
        await sleep(wait);
        text = await listen();
      }
      return { ...turn, text: text.replace(/\s+/g, ' ') || UNCLEAR };
    }),
  );
  return lines.catch((error: unknown) => {
    failed = true;
    throw error;
  });
}

/** Stretches in which nobody speaks. `before` is the index of the line that ends it. */
export function silencesIn(lines: readonly Line[], seconds: number): { start: number; end: number; before: number }[] {
  let spokenUntil = 0;
  return [...lines, { start: seconds, end: seconds }].flatMap(({ start, end }, before) => {
    const silence = { start: spokenUntil, end: start, before };
    spokenUntil = Math.max(spokenUntil, end);
    return silence.end - silence.start >= SILENCE_S ? [silence] : [];
  });
}

/** The transcript as a model reads it. Lines are numbered from 1. */
export function written(lines: readonly Line[], seconds: number): string {
  const silences = new Map(silencesIn(lines, seconds).map(({ start, end, before }) => [before, `(silence, ${(end - start).toFixed(1)} seconds)`]));
  const spoken = lines.map(({ start, end, speaker, text }, i) => `${i + 1} [${clock(start)}-${clock(end)}] ${speaker}: ${text}`);
  return [...spoken, `(the recording ends at ${clock(seconds)})`].flatMap((line, i) => [silences.get(i) ?? [], line].flat()).join('\n');
}
