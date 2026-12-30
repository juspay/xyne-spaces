import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ── DLP (/dlp): reveal a hidden PII value, manage who may reveal, read the reveal log. ──
//
// Stored text holds tokens in place of PII values. A value is shown only through `revealTokens`,
// to a user with a default reveal role or a grant; every attempt is logged, allowed or denied.
// Grants, the log and the scan status are for DLP admins (resource `DLP`, ADMIN).

export const DLP_ENTITY_TYPE = z.enum(['message', 'ticket', 'ticket_title', 'email', 'email_subject', 'form_value', 'ticket_activity']);
const piiType = z.enum(['PAN', 'AADHAAR', 'PHONE', 'EMAIL', 'UPI', 'ALL']);
/** A grant's optional end date, as an ISO date-time. */
const expiry = z.string().datetime({ offset: true }).optional();
const scopeType = z.enum(['WORKSPACE', 'PROJECT', 'BOARD', 'CHANNEL', 'CONVERSATION']);
const dateish = z.union([z.date(), z.string()]);
const id = z.object({ id: z.string().min(1) });

// `grant` and `accessRequest` are given named types: the whole API tree's type is written out for
// the package's declarations, and their inferred shapes, repeated in several answers, take it past
// the size the compiler will write (TS7056).
type Dateish = Date | string;
export interface DlpGrantShape {
  id: string;
  subjectType: 'USER' | 'GROUP';
  userId: string | null;
  userGroupId: string | null;
  scopeType: 'WORKSPACE' | 'PROJECT' | 'BOARD' | 'CHANNEL' | 'CONVERSATION';
  scopeId: string;
  piiType: string;
  source: string;
  createdBy: string;
  createdAt: Dateish;
  revokedAt: Dateish | null;
  revokedBy: string | null;
  revokeReason: string | null;
  expiresAt: Dateish | null;
}
export interface DlpAccessRequestShape {
  id: string;
  requesterId: string;
  entityType: string;
  entityId: string;
  tokenId: string;
  piiType: string;
  contextType: 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE';
  contextId: string;
  channelId: string | null;
  ticketId: string | null;
  link?: string | null | undefined;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'CANCELLED';
  decidedBy: string | null;
  decidedAt: Dateish | null;
  decisionNote: string | null;
  grantId: string | null;
  createdAt: Dateish;
}

const grant: z.ZodType<DlpGrantShape, DlpGrantShape> = z.object({
  id: z.string(),
  subjectType: z.enum(['USER', 'GROUP']),
  userId: z.string().nullable(),
  userGroupId: z.string().nullable(),
  scopeType,
  scopeId: z.string(),
  piiType: z.string(),
  /** ADMIN = the grants page, MENTION = a share from a thread, REQUEST = an approved access request. */
  source: z.string(),
  createdBy: z.string(),
  createdAt: dateish,
  revokedAt: dateish.nullable(),
  /** A user id, or `system` for an automatic revocation. */
  revokedBy: z.string().nullable(),
  revokeReason: z.string().nullable(),
  /** The optional end date: from then on the grant gives nothing. Null = until revoked. */
  expiresAt: dateish.nullable(),
});

export interface DlpAuditRowShape {
  id: string;
  actorUserId: string;
  entityType: string;
  entityId: string;
  tokenId: string;
  piiType: string | null;
  decision: string;
  basis: string | null;
  grantId: string | null;
  denyReason: string | null;
  createdAt: Dateish;
}
/** One row of the reveal log. */
const auditRow: z.ZodType<DlpAuditRowShape, DlpAuditRowShape> = z.object({
  id: z.string(),
  actorUserId: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  /** The token's id part only, never the token. */
  tokenId: z.string(),
  piiType: z.string().nullable(),
  decision: z.string(),
  basis: z.string().nullable(),
  grantId: z.string().nullable(),
  denyReason: z.string().nullable(),
  createdAt: dateish,
});

export interface DlpSharePersonShape {
  userId: string;
  hasAccessByRole: boolean;
  grantId?: string | undefined;
  sharedBy?: string | undefined;
  sharedAt?: Dateish | undefined;
}
/** A person a thread can be shared with, and their share when they have one. */
const sharePerson: z.ZodType<DlpSharePersonShape, DlpSharePersonShape> = z.object({
  userId: z.string(),
  /** Already sees every value of the thread by a default role (its creator, the people on its ticket, …): a share adds nothing. */
  hasAccessByRole: z.boolean(),
  grantId: z.string().optional(),
  sharedBy: z.string().optional(),
  sharedAt: dateish.optional(),
});

// An entry holds either `piiType` and `value`, or `error`. `value` is not the value: it is
// ciphertext the encryption service sealed to the caller's own session key. The backend cannot
// open it and passes it on as it got it; the client opens it with its session key.
const revealResult = z.object({
  token: z.string(),
  piiType: z.string().optional(),
  value: z.string().optional(),
  error: z.literal('not_authorized').optional(),
});

export interface DlpRequestAccessAnswerShape {
  outcome: 'created' | 'pending' | 'not_possible' | 'preview';
  request?: { id: string; status: string; createdAt: Dateish } | undefined;
  context?: { type: 'CONVERSATION' | 'CHANNEL' | 'BOARD' | 'WORKSPACE'; id: string } | undefined;
}
const requestAccessAnswer: z.ZodType<DlpRequestAccessAnswerShape, DlpRequestAccessAnswerShape> = z.object({
  outcome: z.enum(['created', 'pending', 'not_possible', 'preview']),
  request: z.object({ id: z.string(), status: z.string(), createdAt: dateish }).optional(),
  context: z.object({ type: z.enum(['CONVERSATION', 'CHANNEL', 'BOARD', 'WORKSPACE']), id: z.string() }).optional(),
});

export interface DlpStatusShape {
  mode: 'off' | 'audit' | 'enforce';
  counts: Record<string, number>;
  oldestPendingSeconds: number;
  sweepLagSeconds: number;
}
const statusAnswer: z.ZodType<DlpStatusShape, DlpStatusShape> = z.object({
  mode: z.enum(['off', 'audit', 'enforce']),
  /** Rows per scan status: PENDING, SCANNING, CLEAN, TOKENIZED, AUDITED, SKIPPED, FAILED. */
  counts: z.record(z.string(), z.number()),
  oldestPendingSeconds: z.number(),
  /** How far behind the sweeper's check for rows with no scan state is. Rows older than that have all been checked. */
  sweepLagSeconds: z.number(),
});

export interface DlpSettingsShape {
  mode: 'off' | 'audit' | 'enforce';
  allowEmailDomains: string[];
  defaultCountry: string;
  redactCards: boolean;
}
/**
 * The per-workspace DLP settings: the mode, the email domains whose addresses are not hidden, the
 * country a phone number without a country code is read in, and whether card numbers are removed.
 */
const settings: z.ZodType<DlpSettingsShape, DlpSettingsShape> = z.object({
  mode: z.enum(['off', 'audit', 'enforce']),
  allowEmailDomains: z.array(z.string()),
  defaultCountry: z.string(),
  redactCards: z.boolean(),
});

/** A request by a user who can open a row but cannot see a hidden value in it (section 7.8). */
const accessRequest: z.ZodType<DlpAccessRequestShape, DlpAccessRequestShape> = z.object({
  id: z.string(),
  requesterId: z.string(),
  /** The row the token was created in, as in the reveal call. */
  entityType: z.string(),
  entityId: z.string(),
  /** The token's id part only, never the token. */
  tokenId: z.string(),
  piiType: z.string(),
  /** Where the row belongs: its thread, else its channel, else its board, else the workspace. */
  contextType: z.enum(['CONVERSATION', 'CHANNEL', 'BOARD', 'WORKSPACE']),
  contextId: z.string(),
  /** The row's channel and ticket when it has them, to name the place and link to it. */
  channelId: z.string().nullable(),
  ticketId: z.string().nullable(),
  /** In the admin list: the path that opens the ticket, thread or channel, built as for notifications. */
  link: z.string().nullable().optional(),
  reason: z.string(),
  status: z.enum(['PENDING', 'APPROVED', 'DENIED', 'CANCELLED']),
  decidedBy: z.string().nullable(),
  decidedAt: dateish.nullable(),
  decisionNote: z.string().nullable(),
  /** The grant an approval created or found. */
  grantId: z.string().nullable(),
  createdAt: dateish,
});

const shareGrant = z.object({ id: z.string(), userId: z.string(), createdBy: z.string(), createdAt: dateish });

/** `/dlp`. Key order is the mount order. */
// The request shapes of the routes below, each under an interface: an inline shape is written out
// in full inside the API tree's type, and the tree is at the size the compiler will write (TS7056).
// An interface is written by its name. (A `type X = z.infer<…>` alias is not: it is expanded.)
const revealTokensBodyShape = z.object({
  entityType: DLP_ENTITY_TYPE,
  entityId: z.string().min(1),
  /** Full token strings, as they appear in the stored text. */
  tokens: z.array(z.string().min(1).max(256)).min(1).max(20),
});
export interface DlpRevealTokensBody extends z.infer<typeof revealTokensBodyShape> {}
const revealTokensBody: z.ZodType<DlpRevealTokensBody, DlpRevealTokensBody> = revealTokensBodyShape;

const listGrantsQueryShape = z.object({
  scopeType: scopeType.optional(),
  scopeId: z.string().optional(),
  userId: z.string().optional(),
  includeRevoked: z.enum(['true', 'false']).optional(),
});
export interface DlpListGrantsQuery extends z.infer<typeof listGrantsQueryShape> {}
const listGrantsQuery: z.ZodType<DlpListGrantsQuery, DlpListGrantsQuery> = listGrantsQueryShape;

const createGrantBodyShape = z.object({
  subjectType: z.enum(['USER', 'GROUP']),
  userId: z.string().min(1).optional(),
  userGroupId: z.string().min(1).optional(),
  scopeType,
  scopeId: z.string().min(1),
  piiType,
  expiresAt: expiry,
});
export interface DlpCreateGrantBody extends z.infer<typeof createGrantBodyShape> {}
const createGrantBody: z.ZodType<DlpCreateGrantBody, DlpCreateGrantBody> = createGrantBodyShape;

const listConversationShareQueryShape = z.object({ conversationId: z.string().min(1) });
export interface DlpListConversationShareQuery extends z.infer<typeof listConversationShareQueryShape> {}
const listConversationShareQuery: z.ZodType<DlpListConversationShareQuery, DlpListConversationShareQuery> = listConversationShareQueryShape;

const shareConversationBodyShape = z.object({ conversationId: z.string().min(1), userIds: z.array(z.string().min(1)).min(1).max(20) });
export interface DlpShareConversationBody extends z.infer<typeof shareConversationBodyShape> {}
const shareConversationBody: z.ZodType<DlpShareConversationBody, DlpShareConversationBody> = shareConversationBodyShape;

const requestAccessBodyShape = z.object({
  entityType: DLP_ENTITY_TYPE,
  entityId: z.string().min(1),
  /** The one token access is asked for, as the reveal call sends its tokens: a list, here of exactly one. */
  tokens: z.array(z.string().min(1).max(256)).length(1),
  reason: z.string().trim().max(500).optional(),
  preview: z.boolean().optional(),
});
export interface DlpRequestAccessBody extends z.infer<typeof requestAccessBodyShape> {}
const requestAccessBody: z.ZodType<DlpRequestAccessBody, DlpRequestAccessBody> = requestAccessBodyShape;

const listAccessRequestsQueryShape = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'DENIED', 'CANCELLED']).optional(),
  requesterId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.string().optional(),
});
export interface DlpListAccessRequestsQuery extends z.infer<typeof listAccessRequestsQueryShape> {}
const listAccessRequestsQuery: z.ZodType<DlpListAccessRequestsQuery, DlpListAccessRequestsQuery> = listAccessRequestsQueryShape;

const approveAccessRequestBodyShape = z.object({ scopeType, scopeId: z.string().min(1), piiType, expiresAt: expiry });
export interface DlpApproveAccessRequestBody extends z.infer<typeof approveAccessRequestBodyShape> {}
const approveAccessRequestBody: z.ZodType<DlpApproveAccessRequestBody, DlpApproveAccessRequestBody> = approveAccessRequestBodyShape;

const denyAccessRequestBodyShape = z.object({ note: z.string().trim().max(500).optional() });
export interface DlpDenyAccessRequestBody extends z.infer<typeof denyAccessRequestBodyShape> {}
const denyAccessRequestBody: z.ZodType<DlpDenyAccessRequestBody, DlpDenyAccessRequestBody> = denyAccessRequestBodyShape;

const listAuditQueryShape = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  actorUserId: z.string().optional(),
  entityId: z.string().optional(),
  decision: z.enum(['ALLOWED', 'DENIED']).optional(),
  cursor: z.string().optional(),
  limit: z.string().optional(),
});
export interface DlpListAuditQuery extends z.infer<typeof listAuditQueryShape> {}
const listAuditQuery: z.ZodType<DlpListAuditQuery, DlpListAuditQuery> = listAuditQueryShape;

const updateSettingsBodyShape = z.object({ mode: z.enum(['off', 'audit', 'enforce']), allowEmailDomains: z.array(z.string().min(1).max(253)).max(50), defaultCountry: z.string().regex(/^[A-Z]{2}$/), redactCards: z.boolean() });
export interface DlpUpdateSettingsBody extends z.infer<typeof updateSettingsBodyShape> {}
const updateSettingsBody: z.ZodType<DlpUpdateSettingsBody, DlpUpdateSettingsBody> = updateSettingsBodyShape;

export const dlp = route('/dlp', {
  /**
   * The values of up to 20 tokens of one entity. Each token is answered on its own: its value, or
   * `not_authorized` with no detail (the reveal log holds the real reason). 429 from the limiter;
   * 503 `{ code: 'DLP_UNAVAILABLE' }` when the DLP service or the encryption service fails.
   */
  revealTokens: {
    method: 'POST',
    path: '/reveal',
    body: revealTokensBody,
    response: z.object({ results: z.array(revealResult) }),
  },

  listGrants: {
    method: 'GET',
    path: '/grants',
    query: listGrantsQuery,
    response: z.object({ grants: z.array(grant) }),
  },
  /** 409 `{ code: 'GRANT_EXISTS' }` when an identical active grant exists; 400 `{ code: 'INVALID_EXPIRY' }` for an end date that is not in the future. */
  createGrant: {
    method: 'POST',
    path: '/grants',
    body: createGrantBody,
    response: z.object({ grant }),
  },
  /** Sets revokedAt, revokedBy and revokeReason = MANUAL; the row is never deleted. */
  revokeGrant: { method: 'DELETE', path: '/grants/:id', params: id, response: z.object({ revoked: z.literal(true) }) },

  /** The people mentioned in a thread, each with how they stand: sees it by a role, has a share, or neither. */
  listConversationShare: {
    method: 'GET',
    path: '/conversation-grants',
    query: listConversationShareQuery,
    response: z.object({
      canShare: z.boolean(),
      people: z.array(sharePerson),
    }),
  },
  /**
   * Shares a thread's hidden values with people mentioned in it: one conversation-scoped grant per
   * person. An existing active share is returned, not duplicated. 403 `{ code: 'CANNOT_SHARE' }`;
   * 400 `{ code: 'NOT_ELIGIBLE', userIds }`.
   */
  shareConversation: {
    method: 'POST',
    path: '/conversation-grants',
    body: shareConversationBody,
    response: z.object({ grants: z.array(shareGrant) }),
  },
  /** The sharer, or a DLP admin. */
  unshareConversation: { method: 'DELETE', path: '/conversation-grants/:id', params: id, response: z.object({ revoked: z.literal(true) }) },

  /**
   * Asks a DLP admin for access to a hidden value the caller was refused. `created`: a new request.
   * `pending`: the caller already has one waiting for the same place and PII type. `not_possible`,
   * with no detail: anything else (the caller can already see it, cannot open the row, may never
   * reveal, or the token is not genuine), as a reveal refusal never says why.
   *
   * With `preview: true` nothing is created and no reason is needed: the answer is `preview` with
   * the place a request would ask for (`context`), so the form can name it, or `pending` /
   * `not_possible` as above.
   *
   * 400 `{ code: 'REASON_REQUIRED' }` (10 to 500 characters); 400 `{ code: 'REASON_HAS_PII' }` when
   * the reason itself holds personal data; 503 `{ code: 'DLP_UNAVAILABLE' }` when that cannot be
   * checked (nothing is created); 429 from the limiter.
   */
  requestAccess: {
    method: 'POST',
    path: '/access-requests',
    body: requestAccessBody,
    response: requestAccessAnswer,
  },
  /** DLP admins. Newest first. `pendingCount` is for the whole workspace, whatever the filter. */
  listAccessRequests: {
    method: 'GET',
    path: '/access-requests',
    query: listAccessRequestsQuery,
    response: z.object({ requests: z.array(accessRequest), nextCursor: z.string().optional(), pendingCount: z.number() }),
  },
  /**
   * DLP admins, their own request included. Creates a grant (source REQUEST) for the requester, or
   * links the identical active grant when one exists. 409 `{ code: 'ALREADY_DECIDED' }`;
   * 400 `{ code: 'SCOPE_DOES_NOT_COVER' }` when the chosen scope and
   * type would not let the requester see the value they asked for; the grant's own refusals pass
   * through. Every refusal leaves the request pending.
   */
  approveAccessRequest: {
    method: 'POST',
    path: '/access-requests/:id/approve',
    params: id,
    body: approveAccessRequestBody,
    response: z.object({ request: accessRequest, grant }),
  },
  /** DLP admins. 409 `{ code: 'ALREADY_DECIDED' }`. */
  denyAccessRequest: {
    method: 'POST',
    path: '/access-requests/:id/deny',
    params: id,
    body: denyAccessRequestBody,
    response: z.object({ request: accessRequest }),
  },
  /** The requester, while it is pending. 409 `{ code: 'ALREADY_DECIDED' }`. */
  cancelAccessRequest: { method: 'DELETE', path: '/access-requests/:id', params: id, response: z.object({ cancelled: z.literal(true) }) },

  listAudit: {
    method: 'GET',
    path: '/audit',
    query: listAuditQuery,
    response: z.object({
      rows: z.array(auditRow),
      nextCursor: z.string().optional(),
    }),
  },

  /** DLP admins. The workspace's DLP settings; a workspace that never set them has `mode: 'off'`. */
  getSettings: { method: 'GET', path: '/settings', response: settings },
  /**
   * DLP admins. Sets the mode and the email domains that are not hidden; the change is recorded in
   * the audit log. 409 `{ code: 'ENCRYPTION_REQUIRED' }` for `audit` or `enforce` where encryption
   * is off; 400 `{ code: 'INVALID_DOMAIN' }`. Every field is sent: the row is written whole.
   */
  updateSettings: {
    method: 'PUT',
    path: '/settings',
    body: updateSettingsBody,
    response: settings,
  },

  status: {
    method: 'GET',
    path: '/status',
    response: statusAnswer,
  },
});
