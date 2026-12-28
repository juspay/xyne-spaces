import { requestClassifierAnswers } from '@/services/decision/classifierClient';
import { classifierTarget } from '@/services/decision/targets';
import type { AskFailure, DecisionAnswer, DecisionQuestion } from '@/services/decision/types';
import { JoinedText, unreadableText } from '@/services/encryption/egress';
import { ModelError, withRetries } from '../../retry';
import type { AuditMoment, AuditRule } from '../../types';
import { UNCLEAR, silencesIn, written, type Line } from './transcript';

/**
 * Checks rules in the transcript with the XOR model, which answers with a score or a pick, never with
 * text of its own. It is first asked about every rule at once. Then, for the broken ones, which line
 * shows it: a few lines to a question, and then which of the lines picked. When it picks none, it
 * takes its first answer back. The time and the words are our transcript's, so they can't be made up.
 */

/** Lines in one question. The model picks better, and is surer, among a few. */
const PLACES_PER_QUESTION = 12;
/** The model takes at most 64 options in a question; one of ours is "none". */
const MAX_PLACES = 63;
/** A silence this long can be where a rule was broken. */
const LONG_SILENCE_S = 10;
const BROKEN = 0.5;
const NONE = 'none';
const TIMEOUT_MS = 90_000;

const CONTEXT =
  'The transcript of one whole phone call between an agent and a customer, made by speech recognition, so some words and names are misheard. Each line is: number [start-end] speaker: words. Long silences are written between lines. Only what the agent does can break a rule.';

/** Where a rule can be broken: a line that isn't the customer's, or a long silence. */
interface Place {
  key: string;
  start: number;
  end: number;
  speaker: Line['speaker'] | null;
  text: string;
}

export interface Flag {
  ruleId: string;
  probability: number;
  moment: AuditMoment;
}

const placesIn = (lines: readonly Line[], seconds: number): Place[] =>
  [
    ...lines.flatMap(({ start, end, speaker, text }, i) => (speaker === 'customer' || text === UNCLEAR ? [] : [{ key: `L${i + 1}`, start, end, speaker, text }])),
    ...silencesIn(lines, seconds)
      .filter(({ start, end }) => end - start >= LONG_SILENCE_S)
      .map(({ start, end }, i) => ({ key: `S${i + 1}`, start, end, speaker: null, text: `Nobody speaks for ${(end - start).toFixed(0)} seconds` })),
  ].sort((a, b) => a.start - b.start);

const inGroups = <T>(all: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

/** Every question answered, or an error. */
const askXor = (state: Record<string, unknown>, questions: Record<string, DecisionQuestion>, workspaceId: string): Promise<Record<string, DecisionAnswer>> =>
  withRetries(async () => {
    let failure: AskFailure | undefined;
    const answers = await requestClassifierAnswers(state, questions, TIMEOUT_MS, undefined, {
      target: classifierTarget('xor'),
      engine: 'xor',
      workspaceId,
      onFailure: (reason) => {
        failure = reason;
      },
    });
    if (!answers) throw new ModelError('XOR', failure?.kind === 'status' ? failure.status : 0);
    return answers;
  });

export async function readCall(lines: readonly Line[], seconds: number, rules: readonly AuditRule[], workspaceId: string): Promise<Flag[]> {
  const asked = rules.map((rule, i) => ({ key: `R${i + 1}`, rule }));
  type Asked = (typeof asked)[number];
  // The name and the text as one: apart, the model gives other answers than those it was evaluated on.
  const stateFor = (some: readonly Asked[]) => ({
    context: CONTEXT,
    transcript: written(lines, seconds),
    rules: Object.fromEntries(some.map(({ key, rule }) => [key, new JoinedText(unreadableText`${rule.name}. ${rule.content}`)])),
  });

  const scores = await askXor(
    stateFor(asked),
    Object.fromEntries(asked.map(({ key, rule }) => [key, { type: 'noul', instructions: `Does the agent break this rule: ${rule.name}?` }])),
    workspaceId,
  );
  const scoreOf = ({ key }: Asked): number => {
    const answer = scores[key];
    return answer?.type === 'noul' ? answer.noul : 0;
  };

  const places = placesIn(lines, seconds);
  const spoken = places.filter(({ speaker }) => speaker !== null);
  // A rule about the start or the end of the call has only the agent's first or last line to pick.
  const placesFor = { any: places, start: spoken.slice(0, 1), end: spoken.slice(-1) };
  const broken = asked
    .filter((one) => scoreOf(one) >= BROKEN)
    .map((one) => ({ ...one, groups: inGroups(placesFor[one.rule.part], PLACES_PER_QUESTION) }))
    // Without a place nothing the agent said was understood there, so a break can't be confirmed.
    .filter(({ groups }) => groups.length > 0);
  if (broken.length === 0) return [];

  /** For each rule, the places picked from its groups, likeliest first. */
  const pick = async (some: readonly (Asked & { groups: Place[][] })[]): Promise<Map<string, Place[]>> => {
    const picks = await askXor(
      stateFor(some),
      Object.fromEntries(
        some.flatMap(({ key, rule, groups }) =>
          groups.map((group, g): [string, DecisionQuestion] => [
            `${key}_${g}`,
            {
              type: 'choice',
              instructions: `Where does the agent break this rule: ${rule.name}? L is a line of the transcript, S a silence.`,
              criteria: { ...Object.fromEntries(group.map((place) => [place.key, place.text.slice(0, 300)])), [NONE]: 'None of these' },
            },
          ]),
        ),
      ),
      workspaceId,
    );
    const picked = ({ key, groups }: { key: string; groups: Place[][] }): Place[] =>
      groups
        .flatMap((group, g) => {
          const answer = picks[`${key}_${g}`];
          if (answer?.type !== 'choice') return [];
          const place = group.find((one) => one.key === answer.choice);
          return place ? [{ place, p: answer.probabilities[answer.choice] ?? 0 }] : [];
        })
        .sort((a, b) => b.p - a.p)
        .map(({ place }) => place);
    return new Map(some.map((one) => [one.key, picked(one)]));
  };

  const found = await pick(broken);
  // Every group names its likeliest line, even when the break is in another group, so the lines picked
  // are put to the model once more, side by side.
  const several = broken.flatMap((one) => {
    const picked = found.get(one.key)!;
    return picked.length > 1 ? [{ ...one, groups: [picked.slice(0, MAX_PLACES)] }] : [];
  });
  if (several.length > 0) for (const [key, picked] of await pick(several)) found.set(key, picked);

  return broken.flatMap((one): Flag[] => {
    const place = found.get(one.key)![0];
    if (!place) return [];
    const { start, end, speaker, text } = place;
    return [
      {
        ruleId: one.rule.id,
        probability: scoreOf(one),
        moment: { startSeconds: start, endSeconds: end, speaker: speaker === 'unknown' ? null : speaker, quote: text.slice(0, 500) },
      },
    ];
  });
}
