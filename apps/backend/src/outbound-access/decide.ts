import { outboundAccessRules } from '@/outbound-access/rules';
import type { OutboundAccessDecision, OutboundAccessQuestion, OutboundAccessRule } from '@/outbound-access/types';

/**
 * The decision for `question`: its rule's answer, or a refusal for an unknown rule, a rule that
 * does not answer exactly `true`, or any error.
 */
export async function decideOutboundAccess(
  question: OutboundAccessQuestion,
  rules: Readonly<Record<string, OutboundAccessRule>> = outboundAccessRules,
): Promise<OutboundAccessDecision> {
  const rule = Object.prototype.hasOwnProperty.call(rules, question.accessRule) ? rules[question.accessRule] : undefined;
  if (!rule) return { allowed: false, reason: 'unknown_rule' };
  try {
    return (await rule(question.accessRef, question)) === true ? { allowed: true, reason: 'allowed' } : { allowed: false, reason: 'denied' };
  } catch {
    return { allowed: false, reason: 'error' };
  }
}
