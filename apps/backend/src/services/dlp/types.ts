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
export const DLP_DEFAULT_REVEAL_ROLES = [
  'SENDER',
  'CONVERSATION_CREATOR',
  'DM_PARTICIPANT',
  'CHANNEL_ADMIN',
  'TICKET_CREATOR',
  'ASSIGNEE',
  'ASSIGNED_GROUP',
] as const;
export type DlpDefaultRevealRole = (typeof DLP_DEFAULT_REVEAL_ROLES)[number];
/**
 * Where a hidden value may leave as itself (dlp.egressRestore). APP_WEBHOOK: the three events an app
 * needs the real text for (a desk reply it delivers, a changed form field, an inbound email).
 */
export const DLP_EGRESS_RESTORE_KINDS = ['MAIL', 'SOCIAL', 'SLACK_DESK', 'APP_WEBHOOK'] as const;
export type DlpEgressRestoreKind = (typeof DLP_EGRESS_RESTORE_KINDS)[number];

/** Bull priorities: a lower number runs first. */
export const DLP_PRIORITY = { live: 1, sweep: 5, backfill: 10 } as const;

/** What `dlp_field_state.found` holds: counts only, never values. */
export interface DlpFoundCounts {
  found: Array<{ type: string; count: number }>;
  suspected: Array<{ type: string; count: number }>;
  redacted?: Array<{ type: string; count: number }>;
  partial?: true;
}
