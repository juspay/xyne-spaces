import { requestClassifierAnswers } from '@/services/decision/classifierClient';
import { classifierTarget, isEngineConfigured } from '@/services/decision/targets';
import type { DecisionQuestion } from '@/services/decision/types';
import { mapWithConcurrency } from '@/utils/concurrency';
import type { RuleBookInput } from './ruleBooks';
import type { RulePart, RuleTags, RuleVoice } from './types';

/**
 * Sorts rules from their text alone, when their book is saved: the part of the call a rule is about,
 * whether the words or their sound show a break, and whose voice does. The XOR model picks, not the user.
 */

const TIMEOUT_MS = 8_000;
const AT_ONCE = 8;

const PARTS: Record<RulePart, string> = {
  start: 'Only at the start: the rule is about the greeting or introduction',
  end: 'Only at the end: the rule is about what the agent must do before the call ends or how they close it',
  any: 'At any moment: the rule is about how the agent behaves during the call',
};
const VOICES: Record<RuleVoice, string> = {
  agent: "Only the agent's: the rule is about how the agent speaks or sounds, whatever the customer does",
  customer: "Only the customer's: the rule is about how the customer speaks or sounds, not about the agent",
  both: 'Both: it depends on how the agent responds to the customer, on who speaks when, or on nobody speaking',
};
const QUESTIONS: Record<string, DecisionQuestion> = {
  part: { type: 'choice', instructions: 'In which part of a phone call can you see whether the agent broke this rule?', criteria: PARTS },
  // Two questions: asked to choose between words, voice and both, the model says "both" for rules
  // that are only about words.
  transcript: {
    type: 'noul',
    instructions: 'Is this rule about what the agent says, asks, does or leaves out, so that a written transcript of the call shows it?',
  },
  audio: {
    type: 'noul',
    instructions: "Is this rule about how the agent's voice sounds, such as tone, emotion, attitude, volume, speed or clarity, so that a written transcript would miss it?",
  },
  voice: { type: 'choice', instructions: 'Whose voice must be listened to, to tell whether this rule was broken?', criteria: VOICES },
};

type Rule = RuleBookInput['rules'][number];

async function tagsOf({ name, content }: Rule, workspaceId: string): Promise<RuleTags | null> {
  const state = { task: 'Sorting rules used to audit recorded customer support calls.', rule_name: name, rule: content };
  const answers = await requestClassifierAnswers(state, QUESTIONS, TIMEOUT_MS, undefined, { target: classifierTarget('xor'), engine: 'xor', workspaceId });
  const { part, transcript, audio, voice } = answers ?? {};
  if (part?.type !== 'choice' || voice?.type !== 'choice' || transcript?.type !== 'noul' || audio?.type !== 'noul') return null;
  const inWords = transcript.noul >= 0.5;
  const inSound = audio.noul >= 0.5;
  // Every rule is checked in something: in the likelier one when neither is likely.
  const checkedIn = inWords === inSound ? (inWords ? 'both' : transcript.noul >= audio.noul ? 'transcript' : 'audio') : inWords ? 'transcript' : 'audio';
  return { part: part.choice as RulePart, checkedIn, voice: voice.choice as RuleVoice };
}

/** The rules with their tags. One that can't be sorted now stays without: a save never fails on it. */
export async function sortRules(rules: readonly Rule[], workspaceId: string): Promise<Rule[]> {
  if (!isEngineConfigured('xor', { customerContent: true })) return [...rules];
  return mapWithConcurrency(rules, AT_ONCE, async (rule) => ({ ...rule, ...(await tagsOf(rule, workspaceId)) }));
}
