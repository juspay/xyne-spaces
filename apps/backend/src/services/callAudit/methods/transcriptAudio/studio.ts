import { z } from 'zod';
import type { Region } from '../../audio';
import { postToStudio } from '../../decisionStudio';
import type { AuditRule } from '../../types';
import { clock } from './transcript';

/** Decision Studio is asked what is said in a turn, and whether, and where, a rule is heard being broken. */

// Three minutes of audio mostly takes a few seconds, but has taken over 45.
const TIMEOUT_MS = 90_000;

/** The mode that goes by the voice alone, and the one that comes with a transcript. */
type Mode = 'dcn_only' | 'auto';
interface Question {
  id: string;
  text: string;
  options: string[];
}

const answerSchema = z.object({
  answers: z.array(z.object({ id: z.string(), probs: z.record(z.string(), z.number()) })),
  stt: z.object({ text: z.string() }).nullish(),
});
type Answer = z.output<typeof answerSchema>;

/** `wav` is made once the request has its place. */
const ask = (questions: readonly Question[], wav: () => string, mode: Mode): Promise<Answer> =>
  postToStudio(
    'ask',
    () => ({ messages: [{ role: 'user', audio: wav() }], questions, lang: 'auto', include_trace: false, fusion_mode: mode }),
    answerSchema,
    TIMEOUT_MS,
  );

/** How likely it finds an option of a question. */
function chance({ answers }: Answer, { id }: Question, option: string): number {
  const p = answers.find((answer) => answer.id === id)?.probs[option];
  if (p === undefined) throw new Error('Decision Studio left a question unanswered');
  return p;
}

// It has to be asked something to give a transcript; the answer is not used.
const IS_SPOKEN: Question = { id: 'speech', text: 'Is someone speaking in this audio?', options: ['Yes', 'No'] };

/** What is said in a clip; empty when nothing was understood. */
export const transcribe = async (wav: () => string): Promise<string> => {
  const { stt } = await ask([IS_SPOKEN], wav, 'auto');
  if (!stt) throw new Error('Decision Studio gave no transcript');
  return stt.text.trim();
};

// Asked whether a rule was followed, the model misses how the agent sounds; asked whether it hears
// the break, it doesn't. A rule's name says what the break is.
const whoIn = ({ voice }: AuditRule): string => (voice === 'customer' ? 'customer' : 'agent');
const placeOf = ([start, end]: Region): string => `${clock(start)} to ${clock(end)}`;

/** How likely each rule is heard being broken in each of these places of a clip, by rule id. */
export async function hearWhere(rules: readonly AuditRule[], places: readonly Region[], wav: () => string): Promise<Map<string, number[]>> {
  const questions = rules.map((rule, i) => ({
    id: `rule_${i + 1}`,
    text: `In which part of this recording is this heard: ${rule.name}?`,
    options: [...places.map(placeOf), `None, the ${whoIn(rule)} sounds normal the whole time`],
  }));
  const answer = await ask(questions, wav, 'dcn_only');
  return new Map(rules.map((rule, i) => [rule.id, places.map((place) => chance(answer, questions[i]!, placeOf(place)))]));
}

/** How likely each rule is heard being broken in a clip, by rule id. `said`: who speaks when, for a clip with both voices. */
export async function hearWhether(rules: readonly AuditRule[], wav: () => string, said: string | null): Promise<Map<string, number>> {
  const intro = said ? `This is part of a phone call between a support agent and a customer. Who speaks when in this recording:\n${said}\n` : '';
  const questions = rules.map((rule, i) => ({
    id: `rule_${i + 1}`,
    text: `${intro}Is this heard anywhere in this recording: ${rule.name}?`,
    options: [`Yes: ${rule.name}`, `No, the ${whoIn(rule)} sounds normal`],
  }));
  const answer = await ask(questions, wav, 'dcn_only');
  return new Map(rules.map((rule, i) => [rule.id, chance(answer, questions[i]!, `Yes: ${rule.name}`)]));
}
