import { wavOf, type Region } from '../../audio';
import type { Call, Turn } from '../../turns';
import { RULE_PARTS, RULE_VOICES, type AuditRule, type RulePart } from '../../types';
import type { Flag } from './read';
import { hearWhere, hearWhether } from './studio';
import { clock, type Line } from './transcript';

/**
 * Checks the rules about how someone sounds. The call is heard three minutes at a time, so the model
 * hears each turn in its context, and is asked for each rule which of ten turns the break is heard in,
 * or none. The likeliest turns are then heard on their own, and that answer decides.
 *
 * A rule says whose voice is listened to. With both, a turn is heard with what was said around it, and
 * the model is told who speaks when.
 */

/** Turns in one question. With "none" it stays under the service's advice of 12 options. */
const MAX_TURNS = 10;
/** How much of the call is in one request. */
const CHUNK_S = 180;
/** Of the turns in one question, the likeliest are heard on their own. */
const KEEP = 3;
const HEARD = 0.5;
/** How much of the call its opening and its close are. */
const OPENING_S = 20;
/** Kept around the audio sent, so its first and last words are whole. */
const EDGE_S = 0.2;
/** Heard around a turn when both voices are: what the agent answers, and how it is taken. */
const BEFORE_S = 5;
const AFTER_S = 3;

const NAMES: Record<Turn['speaker'], string> = { agent: 'Agent', customer: 'Customer', unknown: 'Someone' };

/** Who speaks when in a stretch of the call, with times from its start. */
const saidIn = (lines: readonly Line[], from: number, to: number): string =>
  lines
    .filter(({ start, end }) => start < to && end > from)
    .map(({ start, end, speaker, text }) => `${clock(Math.max(start, from) - from)} to ${clock(Math.min(end, to) - from)} ${NAMES[speaker]}${text && `: ${text}`}`)
    .join('\n');

/** The turns a rule about this part of the call is checked on. */
function turnsOfPart(turns: readonly Turn[], part: RulePart): readonly Turn[] {
  const first = turns[0];
  const last = turns.at(-1);
  if (!first || !last || part === 'any') return turns;
  return part === 'start'
    ? turns.filter((turn) => turn === first || turn.end - first.start <= OPENING_S)
    : turns.filter((turn) => turn === last || last.end - turn.start <= OPENING_S);
}

/** The turns of each three minutes. A turn is never cut in two. */
function chunksOf(turns: readonly Turn[]): Turn[][] {
  const chunks: Turn[][] = [];
  for (const turn of turns) {
    const chunk = chunks.at(-1);
    if (chunk && turn.end - chunk[0]!.start <= CHUNK_S) chunk.push(turn);
    else chunks.push([turn]);
  }
  return chunks;
}

/**
 * Hears the call for these rules. It goes one request at a time: several at once made the service time
 * out. `transcript` is asked for only when a rule needs both voices. `onFlag` gets each break as it is
 * found, so those found before an error are kept.
 */
export async function listenToCall(
  { seconds, turns, tracks }: Call,
  rules: readonly AuditRule[],
  transcript: () => Promise<Line[]>,
  onFlag: (flag: Flag) => void,
): Promise<void> {
  const work = RULE_VOICES.flatMap((voice) => {
    // With both voices heard, it is still the agent who breaks the rule.
    const other = voice === 'customer' ? 'agent' : 'customer';
    const heard = turns.filter(({ speaker }) => speaker !== other);
    return RULE_PARTS.flatMap((part) => {
      const asked = rules.filter((rule) => rule.voice === voice && rule.part === part);
      return asked.length === 0 ? [] : chunksOf(turnsOfPart(heard, part)).map((chunk) => ({ voice, asked, chunk }));
    });
  });
  // Without the words, who speaks when is still known.
  const lines = work.some(({ voice }) => voice === 'both') ? await transcript().catch(() => turns.map((turn): Line => ({ ...turn, text: '' }))) : [];

  for (const { voice, asked, chunk } of work) {
    const clip = (from: number, to: number) => () => wavOf(tracks[voice], from, Math.min(seconds, to));

    const from = Math.max(0, chunk[0]!.start - EDGE_S);
    // Two people can talk at once, so the last to start may not be the last to end.
    const whole = clip(from, Math.max(...chunk.map(({ end }) => end)) + EDGE_S);
    const likely = new Map<Turn, AuditRule[]>();
    for (let i = 0; i < chunk.length; i += MAX_TURNS) {
      const some = chunk.slice(i, i + MAX_TURNS);
      const chances = await hearWhere(asked, some.map(({ start, end }): Region => [start - from, end - from]), whole);
      for (const rule of asked) {
        const ranked = some.map((turn, n) => ({ turn, p: chances.get(rule.id)![n]! })).sort((a, b) => b.p - a.p);
        for (const { turn } of ranked.slice(0, KEEP)) likely.set(turn, [...(likely.get(turn) ?? []), rule]);
      }
    }

    // What is asked about the same turn goes in one request.
    for (const [turn, some] of likely) {
      const start = Math.max(0, turn.start - (voice === 'both' ? BEFORE_S : EDGE_S));
      const end = turn.end + (voice === 'both' ? AFTER_S : EDGE_S);
      const chances = await hearWhether(some, clip(start, end), voice === 'both' ? saidIn(lines, start, end) : null);
      for (const { id: ruleId } of some) {
        const probability = chances.get(ruleId)!;
        if (probability < HEARD) continue;
        const speaker = turn.speaker === 'unknown' ? null : turn.speaker;
        onFlag({ ruleId, probability, moment: { startSeconds: turn.start, endSeconds: turn.end, speaker, quote: null } });
      }
    }
  }
}
