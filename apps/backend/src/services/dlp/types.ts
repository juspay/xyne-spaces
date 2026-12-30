// DLP (PII tokenization): names shared by the queue, the worker, the orchestrator and the API.
// The enum-like database columns of the three DLP tables are text; these are their values.

export const DLP_ENTITY_TYPES = ['message', 'ticket', 'ticket_title', 'email', 'email_subject', 'form_value', 'ticket_activity'] as const;
export type DlpEntityType = (typeof DLP_ENTITY_TYPES)[number];

/** One scanned column of one row. */
export interface EntityRef {
  entityType: DlpEntityType;
  /** The row id. */
  entityId: string;
  workspaceId: string;
}

export const DlpScanStatus = {
  PENDING: 'PENDING',
  SCANNING: 'SCANNING',
  CLEAN: 'CLEAN',
  TOKENIZED: 'TOKENIZED',
  AUDITED: 'AUDITED',
  SKIPPED: 'SKIPPED',
  FAILED: 'FAILED',
} as const;
export type DlpScanStatus = (typeof DlpScanStatus)[keyof typeof DlpScanStatus];
export const DLP_SCAN_STATUSES = Object.values(DlpScanStatus);

export type DlpScanReason = 'create' | 'update' | 'sweep' | 'backfill' | 'backfill-rescan';

export interface DlpScanJob extends EntityRef {
  reason: DlpScanReason;
  /** Epoch ms. */
  enqueuedAt: number;
}

export type DlpMode = 'off' | 'audit' | 'enforce';
export type ValueMode = 'dek' | 'raw';

export const DLP_PII_GRANT_TYPES = ['PAN', 'AADHAAR', 'PHONE', 'EMAIL', 'UPI', 'ALL'] as const;
/**
 * The roles that see a row's hidden values without a grant. One list for every workspace, read by
 * the reveal rule and the share rule alike. A channel admin is not one: a team lead who needs the
 * values gets a channel-scope grant.
 */
export const DLP_DEFAULT_REVEAL_ROLES = [
  'SENDER',
  'CONVERSATION_CREATOR',
  'DM_PARTICIPANT',
  'TICKET_CREATOR',
  'ASSIGNEE',
  'ASSIGNED_GROUP',
] as const;
export type DlpDefaultRevealRole = (typeof DLP_DEFAULT_REVEAL_ROLES)[number];
/**
 * Where a hidden value may leave as itself (dlp.egressRestore). APP_WEBHOOK: the three events an app
 * needs the real text for (a desk reply it delivers, a changed form field, an inbound email).
 *
 * Known limit: a Slack desk reply is not in this list and carries placeholders. It is sent sealed
 * as a plain `request`, which never restores (a request can go to any URL). It restores again
 * once the encryption service has a Slack-only target type for it.
 */
export const DLP_EGRESS_RESTORE_KINDS = ['MAIL', 'SOCIAL', 'APP_WEBHOOK'] as const;
export type DlpEgressRestoreKind = (typeof DLP_EGRESS_RESTORE_KINDS)[number];

/**
 * `pii_reveal_grants.activeKey`: who, where and which type, set while a grant is active and
 * cleared when it is revoked. It is unique, so two identical grants cannot both be active.
 */
export const grantActiveKey = (grant: {
  workspaceId: string;
  userId: string | null;
  userGroupId: string | null;
  scopeType: string;
  scopeId: string;
  piiType: string;
}): string => [grant.workspaceId, grant.userId ? `u:${grant.userId}` : `g:${grant.userGroupId}`, grant.scopeType, grant.scopeId, grant.piiType].join(':');

/** The columns every revocation writes. It frees the grant's `activeKey`. */
export const revokedNow = (revokedBy: string, revokeReason: string, at = new Date()) => ({ revokedAt: at, revokedBy, revokeReason, activeKey: null });

/** A pending access request is cancelled after this many days, so the person can ask again. */
export const ACCESS_REQUEST_EXPIRY_DAYS = 30;

/** Bull priorities: a lower number runs first. */
export const DLP_PRIORITY = { live: 1, sweep: 5, backfill: 10 } as const;

/** What `dlp_field_state.found` holds: counts only, never values. */
export interface DlpFoundCounts {
  found: Array<{ type: string; count: number }>;
  suspected: Array<{ type: string; count: number }>;
  redacted?: Array<{ type: string; count: number }>;
  partial?: true;
}
