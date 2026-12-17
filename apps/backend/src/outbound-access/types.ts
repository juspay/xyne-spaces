import type { OutboundResource } from '@/services/encryption/types';

/**
 * What a rule is given: the credential's own rule and reference (from its row in the encryption
 * service, never from a caller), and the request as the caller asked for it.
 */
export interface OutboundAccessQuestion {
  /** From the credential's row: which rule decides, e.g. `DESK_MAILBOX`. */
  accessRule: string;
  /** From the credential's row: what the rule checks against, e.g. the desk's external-source id. */
  accessRef: string;
  credentialId: string;
  /** The credential's name. */
  name: string;
  orgId: string;
  workspaceId: string;
  /** The caller's Istio identity, as the encryption service read it. */
  caller: string;
  purpose: string;
  method: string;
  path: string;
  /** What the request is made for, as the caller named it: to be checked in the backend's data. */
  resource: OutboundResource;
}

/**
 * Whether `question.resource` may use the credential tied to `accessRef`. Must decide from the
 * backend's own data (never on the caller's word alone) and return `true` only when proven.
 */
export type OutboundAccessRule = (accessRef: string, question: OutboundAccessQuestion) => Promise<boolean>;

export type OutboundAccessDecision = { allowed: boolean; reason: 'allowed' | 'unknown_rule' | 'denied' | 'error' };
