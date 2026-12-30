// Plain-language names for the values the DLP API returns.
import type { DlpGrantScopeType, DlpStatus } from '../../services/dlpService';

export const MODE_TEXT: Record<DlpStatus['mode'], { label: string; meaning: string }> = {
  off: { label: 'Off', meaning: 'Nothing is scanned and no value is hidden.' },
  audit: {
    label: 'Audit',
    meaning: 'Text is scanned and what is found is counted, but no value is hidden yet.',
  },
  enforce: {
    label: 'Enforce',
    meaning: 'Personal values found in text are hidden and shown only to people with access.',
  },
};

const SCAN_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Waiting to be scanned',
  SCANNING: 'Being scanned',
  CLEAN: 'Scanned, nothing found',
  TOKENIZED: 'Scanned, values hidden',
  AUDITED: 'Scanned in audit mode',
  SKIPPED: 'Skipped',
  FAILED: 'Scan failed, will be retried',
};
export const SCAN_STATUS_ORDER = Object.keys(SCAN_STATUS_LABELS);
export const scanStatusLabel = (status: string): string => SCAN_STATUS_LABELS[status] ?? status;

export const SCOPE_LABELS: Record<DlpGrantScopeType, string> = {
  WORKSPACE: 'Whole workspace',
  PROJECT: 'Project',
  BOARD: 'Board',
  CHANNEL: 'Channel',
  CONVERSATION: 'One thread',
};

const SOURCE_LABELS: Record<string, string> = {
  ADMIN: 'Admin',
  MENTION: 'Shared from a thread',
  REQUEST: 'Request',
};
export const sourceLabel = (source: string): string => SOURCE_LABELS[source] ?? source;

const REQUEST_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Waiting',
  APPROVED: 'Approved',
  DENIED: 'Denied',
  CANCELLED: 'Cancelled by the requester',
};
export const requestStatusLabel = (status: string): string =>
  REQUEST_STATUS_LABELS[status] ?? status;

const REVOKE_REASONS: Record<string, string> = {
  MANUAL: 'Revoked by a person',
  REMOVED_FROM_CHANNEL: 'The person was removed from the channel',
  REMOVED_FROM_WORKSPACE: 'The person left or was deactivated',
  MENTION_REMOVED: 'The mention was removed from the thread',
  GROUP_DELETED: 'The user group was deleted',
  EXPIRED: 'The end date passed',
};
export const revokeReasonLabel = (reason: string | null): string =>
  reason ? (REVOKE_REASONS[reason] ?? reason) : '';

const ENTITY_LABELS: Record<string, string> = {
  message: 'Message',
  ticket: 'Ticket description',
  ticket_title: 'Ticket title',
  email: 'Email body',
  email_subject: 'Email subject',
  form_value: 'Ticket field',
  ticket_activity: 'Ticket activity',
  form_field: 'Ticket filter',
};
export const entityLabel = (entityType: string): string => ENTITY_LABELS[entityType] ?? entityType;

const BASIS_LABELS: Record<string, string> = {
  GRANT: 'Access given by an admin or a share',
  SENDER: 'Sent the message',
  CONVERSATION_CREATOR: 'Started the thread',
  DM_PARTICIPANT: 'Member of the direct message',
  CHANNEL_ADMIN: 'Admin of the channel',
  TICKET_CREATOR: 'Created the ticket',
  ASSIGNEE: 'Assigned to the ticket',
  ASSIGNED_GROUP: 'In the group assigned to the ticket',
  EGRESS: 'Sent out in a reply or to an app',
  FINGERPRINT: 'Typed into a ticket filter',
};
const DENY_LABELS: Record<string, string> = {
  not_eligible: 'This kind of account cannot see hidden values',
  no_entity_access: 'Cannot open the place the value is shown in',
  malformed_token: 'The value reference was not valid',
  origin_not_found: 'The place the value was first written no longer exists',
  no_origin_access: 'Cannot open the place the value was first written',
  no_grant: 'No access to this value',
  rate_limited: 'Too many requests in a short time',
  unknown_token: 'The value reference was not genuine',
  not_present: 'The value is no longer in that text',
};
/** Why a reveal was allowed or refused, in plain words; the raw code when it is not known. */
export const auditReasonLabel = (row: {
  decision: string;
  basis: string | null;
  denyReason: string | null;
}): string => {
  if (row.decision === 'ALLOWED') {
    return row.basis ? (BASIS_LABELS[row.basis] ?? row.basis) : '';
  }
  return row.denyReason ? (DENY_LABELS[row.denyReason] ?? row.denyReason) : '';
};

export const formatDateTime = (value: string): string => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const two = (value: number): string => String(value).padStart(2, '0');

/** Today as a date input's value (`YYYY-MM-DD`), in the viewer's time zone. */
export const todayAsDay = (now: Date = new Date()): string =>
  `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;

/**
 * A date input's value (`YYYY-MM-DD`) as the end date of an access: the last moment of that day in
 * the viewer's time zone, as an ISO date-time. Undefined for no date or a date that is not one.
 */
export const expiryFromDay = (day: string): string | undefined => {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!parts) {
    return undefined;
  }
  const date = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), 23, 59, 59, 999);
  return Number.isNaN(date.getTime()) || date.getDate() !== Number(parts[3])
    ? undefined
    : date.toISOString();
};

export const formatAge = (seconds: number): string => {
  if (seconds < 60) {
    return `${Math.round(seconds)} seconds`;
  }
  if (seconds < 3600) {
    return `${Math.round(seconds / 60)} minutes`;
  }
  if (seconds < 86_400) {
    return `${Math.round(seconds / 3600)} hours`;
  }
  return `${Math.round(seconds / 86_400)} days`;
};

// ── the place picker of the give-access dialog ──────────────────────────────────────────────

/**
 * What a change of the picker's text means. The combobox reports an empty text on every pick
 * (once from the library, once from its wrapper), so an empty text while something is selected is
 * never the user clearing the field: the clear button does that. Other text while something is
 * selected is the user starting a new search, which drops the selection.
 */
export const pickerInputAction = (
  text: string,
  selectedName: string | undefined,
): 'ignore' | 'search' | 'replace' => {
  if (selectedName === undefined) {
    return 'search';
  }
  return text === '' || text === selectedName ? 'ignore' : 'replace';
};

/** The selection after a pick (`null` from the combobox means nothing was picked: keep it). */
export const pickerSelectionAfter = (current: string, picked: string | null): string =>
  picked ?? current;

const TYPE_VALUE_WORDS: Record<string, string> = {
  ALL: 'hidden',
  PAN: 'PAN',
  AADHAAR: 'Aadhaar',
  PHONE: 'Phone',
  EMAIL: 'Email',
  UPI: 'UPI ID',
};

/**
 * The line shown when approving a request would give more than one thread: what the chosen
 * scope covers. Null for a single thread, which is exactly what was asked for.
 */
export const scopeWarning = (
  scopeType: DlpGrantScopeType,
  placeName: string | undefined,
  piiType: string,
): string | null => {
  const what = `every ${TYPE_VALUE_WORDS[piiType] ?? piiType} value`;
  switch (scopeType) {
    case 'CONVERSATION':
      return null;
    case 'CHANNEL':
      return `Gives access to ${what} in ${placeName ? `channel ${placeName}` : 'the whole channel'}, not only the one asked for.`;
    case 'BOARD':
      return `Gives access to ${what} on ${placeName ? `board ${placeName}` : 'the whole board'}, not only the one asked for.`;
    case 'PROJECT':
      return `Gives access to ${what} in ${placeName ? `project ${placeName}` : 'the whole project'}, not only the one asked for.`;
    default:
      return `Gives access to ${what} in the whole workspace, not only the one asked for.`;
  }
};

// ── the Requests tab ────────────────────────────────────────────────────────────────────────

/** The in-app path that opens the place a request is about, or null when there is none to open. */
export const requestPlacePath = (request: {
  contextType: string;
  contextId: string;
  channelId: string | null;
  ticketId: string | null;
}): string | null => {
  if (request.contextType === 'CONVERSATION' && request.channelId) {
    return `/chat/dir/${encodeURIComponent(request.channelId)}/${encodeURIComponent(request.contextId)}`;
  }
  if (request.contextType === 'CHANNEL') {
    return `/chat/dir/${encodeURIComponent(request.contextId)}`;
  }
  return null;
};

const TABS = ['access', 'requests', 'log', 'status'] as const;
export type DataProtectionTab = (typeof TABS)[number];
/** The tab a `?tab=` value names; null when it names none. */
export const tabFromQuery = (value: string | null): DataProtectionTab | null =>
  (TABS as readonly string[]).includes(value ?? '') ? (value as DataProtectionTab) : null;
