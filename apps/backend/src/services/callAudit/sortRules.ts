import { requestClassifierAnswers } from '@/services/decision/classifierClient';
import { classifierTarget, isEngineConfigured } from '@/services/decision/targets';
import type { DecisionQuestion } from '@/services/decision/types';
import { mapWithConcurrency } from '@/utils/concurrency';
import type { RuleBookInput } from './ruleBooks';
import type { RulePart } from './types';

/**
 * Finds the part of the call each rule is about, from its text alone, when its book is saved. The XOR
 * model picks, not the user.
 */

const TIMEOUT_MS = 8_000;
const AT_ONCE = 8;

const PARTS: Record<RulePart, string> = {
  start: 'Only at the start: the rule is about the greeting or introduction',
  end: 'Only at the end: the rule is about what the agent must do before the call ends or how they close it',
  any: 'At any moment: the rule is about how the agent behaves during the call',
};
const QUESTIONS: Record<string, DecisionQuestion> = {
  part: { type: 'choice', instructions: 'In which part of a phone call can you see whether the agent broke this rule?', criteria: PARTS },
};

type Rule = RuleBookInput['rules'][number];

async function partOf({ name, content }: Rule, workspaceId: string): Promise<{ part?: RulePart }> {
  const state = { task: 'Sorting rules used to audit recorded customer support calls.', rule_name: name, rule: content };
  const answers = await requestClassifierAnswers(state, QUESTIONS, TIMEOUT_MS, undefined, { target: classifierTarget('xor'), engine: 'xor', workspaceId });
  const part = answers?.part;
  return part?.type === 'choice' ? { part: part.choice as RulePart } : {};
}

/** The rules with their part. One that can't be sorted now stays without: a save never fails on it. */
export async function sortRules(rules: readonly Rule[], workspaceId: string): Promise<Rule[]> {
  if (!isEngineConfigured('xor', { customerContent: true })) return [...rules];
  return mapWithConcurrency(rules, AT_ONCE, async (rule) => ({ ...rule, ...(await partOf(rule, workspaceId)) }));
}
