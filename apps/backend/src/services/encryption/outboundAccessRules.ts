/**
 * Who may use an outbound credential: the backend's access rules, one per `accessRule`.
 *
 * Each credential in the encryption service stores which rule decides (`accessRule`, e.g.
 * `DESK_MAILBOX`) and what that rule checks against (`accessRef`, e.g. the desk's external-source
 * id). The encryption service reads both from the credential's row, never from a caller, and asks
 * the backend (`POST /internal/outbound/verify`) before it opens the login. The rule then decides,
 * from the backend's own data, whether the request's `resource` may use the credential tied to
 * `accessRef`: never on the caller's word alone. An unknown rule is refused, and so is any error.
 *
 * Adding a rule: one entry below, e.g.
 *   DESK_MAILBOX: (ref, q) => the resource is external source `ref` (or a pending outgoing message
 *                 in its channel), the source is active, and it is in `q.workspaceId`.
 */
import type { OutboundResource } from '@/services/encryption/types';

/** What a rule is given: the credential's own rule and reference, and the request as asked. */
export interface OutboundAccessQuestion {
  /** From the credential's row. */
  accessRule: string;
  /** From the credential's row: what the rule checks against. */
  accessRef: string;
  credentialId: string;
  /** The credential's name. */
  name: string;
  orgId: string;
  workspaceId: string;
  /** The caller's Istio identity. */
  caller: string;
  purpose: string;
  method: string;
  path: string;
  /** What the request is made for, as the caller named it: to be checked in the backend's data. */
  resource: OutboundResource;
}

/** Whether `question.resource` may use the credential tied to `accessRef`, from the backend's own data. */
export type OutboundAccessRule = (accessRef: string, question: OutboundAccessQuestion) => Promise<boolean>;

/** The rules, by `accessRule`. None yet: the first feature that uses credentials adds its rule. */
export const outboundAccessRules: Readonly<Record<string, OutboundAccessRule>> = {};

/** The decision for `question`: its rule's answer, or `false` for an unknown rule or any error. */
export async function decideOutboundAccess(
  question: OutboundAccessQuestion,
  rules: Readonly<Record<string, OutboundAccessRule>> = outboundAccessRules,
): Promise<{ allowed: boolean; reason: 'allowed' | 'unknown_rule' | 'denied' | 'error' }> {
  const rule = Object.prototype.hasOwnProperty.call(rules, question.accessRule) ? rules[question.accessRule] : undefined;
  if (!rule) return { allowed: false, reason: 'unknown_rule' };
  try {
    return (await rule(question.accessRef, question)) === true ? { allowed: true, reason: 'allowed' } : { allowed: false, reason: 'denied' };
  } catch {
    return { allowed: false, reason: 'error' };
  }
}
