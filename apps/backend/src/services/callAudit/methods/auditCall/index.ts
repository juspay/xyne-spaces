import { z } from 'zod';
import { decode, flacOf, isMp3, isTwoSided, secondsOf } from '../../audio';
import { askForAudit, studioUnavailable } from '../../decisionStudio';
import {
  MAX_RECORDING_BYTES,
  PermanentAuditError,
  RECORDING_EXTENSIONS,
  type AuditInput,
  type AuditMethod,
  type AuditMoment,
  type AuditRule,
  type RuleFinding,
  type RuleResult,
} from '../../types';

/**
 * Decision Studio's own audit of a whole call (`/v1/decision/audit_call`): the recording and every rule
 * go in one request. For a broken rule it cites the moments that show it, with a speaker and a time as
 * text ("1:20.3" or "1:34.0-1:38.2"). Where a moment starts and ends exactly is looked up in what it
 * sends along: the speaker's turn in its transcript or, for a silence, its measurements.
 */

const MAX_MINUTES = 30;
// A call of 20 minutes has taken a minute.
const TIMEOUT_MS = 180_000;

const span = z.object({ start_s: z.number(), end_s: z.number() });
const spans = z.array(span).default([]);
const answerSchema = z.object({
  transcript: z.array(span.extend({ speaker: z.string(), text: z.string() })),
  telemetry: z.object({ silence_gaps: spans, agent_long_silences: spans, disruptive_interruptions: spans }),
  rule_results: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      probs: z.object({ Violation: z.number() }),
      evidence_spans: z.array(z.object({ ts: z.string(), speaker: z.string().nullish(), quote: z.string().nullish() })).default([]),
    }),
  ),
});
type Answer = z.output<typeof answerSchema>;
type Cited = Answer['rule_results'][number]['evidence_spans'][number];

/** Any other status is no answer. One is "review", for a rule it is not sure of: mostly those are not broken. */
const RESULTS = new Map<string, RuleResult>([
  ['violation', 'broken'],
  ['compliant', 'not_broken'],
  ['not_applicable', 'not_broken'],
]);
const SPEAKERS = new Map<string, AuditMoment['speaker']>([
  ['AGENT', 'agent'],
  ['CALLER', 'customer'],
]);
const SILENCE = 'SILENCE';

/**
 * Whether the agent says anything. For one who never speaks, Decision Studio still writes lines and finds
 * broken rules: the lines have only a few letters, or more than anyone can say in their time.
 */
const agentSpeaks = ({ transcript }: Answer): boolean =>
  transcript.some(({ speaker, text, start_s, end_s }) => {
    const letters = text.trim().length;
    return speaker === 'AGENT' && letters >= 10 && letters <= 30 * (end_s - start_s);
  });

/** The times as text have one decimal. */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.1;
const secondsAt = (clock: string): number =>
  /^\d+(:\d+)+(\.\d+)?$/.test(clock.trim()) ? clock.split(':').reduce((total, part) => total * 60 + Number(part), 0) : NaN;

/** Where in the call a citation is. None when its time is not one in this call. */
function momentOf({ ts, speaker, quote }: Cited, { transcript, telemetry }: Answer, seconds: number): AuditMoment[] {
  const [start = NaN, end] = ts.split('-').map(secondsAt);
  if (!(start >= 0 && start <= seconds)) return [];
  const said = transcript.filter((turn) => turn.speaker === speaker);
  const known =
    said.find((turn) => near(turn.start_s, start)) ??
    [...telemetry.silence_gaps, ...telemetry.agent_long_silences, ...telemetry.disruptive_interruptions].find(
      (one) => near(one.start_s, start) && (end === undefined || near(one.end_s, end)),
    );
  const startSeconds = known?.start_s ?? start;
  const until = known?.end_s ?? end ?? said.find((turn) => turn.start_s <= start && start < turn.end_s)?.end_s ?? start;
  const endSeconds = Math.min(seconds, Math.max(startSeconds, until));
  return [
    {
      startSeconds,
      endSeconds,
      speaker: SPEAKERS.get(speaker ?? '') ?? null,
      quote: speaker === SILENCE ? `Nobody speaks for ${(endSeconds - startSeconds).toFixed(0)} seconds` : quote?.trim().slice(0, 500) || null,
    },
  ];
}

function findingOf({ id: ruleId }: AuditRule, answer: Answer, seconds: number): RuleFinding {
  const found = answer.rule_results.find(({ id }) => id === ruleId);
  const result = RESULTS.get(found?.status ?? '') ?? 'unchecked';
  if (!found || result !== 'broken') return { ruleId, result, probability: null, moments: [] };
  return { ruleId, result, probability: found.probs.Violation, moments: found.evidence_spans.flatMap((cited) => momentOf(cited, answer, seconds)) };
}

async function check({ audio, agentSide, rules }: AuditInput): Promise<RuleFinding[]> {
  const channels = await decode(audio, MAX_MINUTES);
  const oneTrack = !isTwoSided(channels);
  // It takes an MP3 as it is. Two channels with one voice between them are sent as one: it would take
  // everyone in them for the agent.
  const sent = isMp3(audio) && !(oneTrack && channels.length > 1) ? audio : await flacOf(audio, { oneTrack, maxMinutes: MAX_MINUTES });
  const answer = await askForAudit(
    () => ({
      audio: sent.toString('base64'),
      rules: rules.map(({ id, name, content, part }) => ({ id, name, text: content, checkedOn: part })),
      // On one track it tells the two voices apart by itself.
      agent_channel: oneTrack ? 'auto' : agentSide === 'left' ? 0 : 1,
      include_evidence: true,
    }),
    answerSchema,
    TIMEOUT_MS,
  );
  if (!agentSpeaks(answer)) throw new PermanentAuditError('Little or no agent speech was found in this call. Check which side the agent is on.');
  if (!rules.some(({ id }) => answer.rule_results.some((one) => one.id === id))) throw new Error('Decision Studio checked none of the rules');
  return rules.map((rule) => findingOf(rule, answer, secondsOf(channels)));
}

export const auditCall: AuditMethod = {
  id: 'audit-call',
  name: 'Decision Studio',
  description: 'Decision Studio hears the whole call and checks all rules at once',
  unavailable: studioUnavailable,
  recordings: { extensions: RECORDING_EXTENSIONS, maxBytes: MAX_RECORDING_BYTES },
  check,
};
