import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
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
export const dlp = route('/dlp', {
  /**
   * The values of up to 20 tokens of one entity. Each token is answered on its own: its value, or
   * `not_authorized` with no detail (the reveal log holds the real reason). 429 from the limiter;
   * 503 `{ code: 'DLP_UNAVAILABLE' }` when the DLP service or the encryption service fails.
   */
  revealTokens: {
    method: 'POST',
    path: '/reveal',
    body: z.object({
      entityType: DLP_ENTITY_TYPE,
      entityId: z.string().min(1),
      /** Full token strings, as they appear in the stored text. */
      tokens: z.array(z.string().min(1).max(256)).min(1).max(20),
    }),
    // One object shape, not a union of two: the answer step finds `unreadableString()` fields
    // through objects, arrays and `.optional()` only, and refuses to send one it cannot find.
    // An entry holds either `piiType` and `value`, or `error`.
    response: z.object({
      results: z.array(
        z.object({
          token: z.string(),
          piiType: z.string().optional(),
          value: unreadableString().optional(),
          error: z.literal('not_authorized').optional(),
        }),
      ),
    }),
  },

  listGrants: {
    method: 'GET',
    path: '/grants',
    query: z.object({
      scopeType: scopeType.optional(),
      scopeId: z.string().optional(),
      userId: z.string().optional(),
      includeRevoked: z.enum(['true', 'false']).optional(),
    }),
    response: z.object({ grants: z.array(grant) }),
  },
  /** 409 `{ code: 'GRANT_EXISTS' }` when an identical active grant exists; 400 `{ code: 'INVALID_EXPIRY' }` for an end date that is not in the future. */
  createGrant: {
    method: 'POST',
    path: '/grants',
    body: z.object({
      subjectType: z.enum(['USER', 'GROUP']),
      userId: z.string().min(1).optional(),
      userGroupId: z.string().min(1).optional(),
      scopeType,
      scopeId: z.string().min(1),
      piiType,
      expiresAt: expiry,
    }),
    response: z.object({ grant }),
  },
  /** Sets revokedAt, revokedBy and revokeReason = MANUAL; the row is never deleted. */
  revokeGrant: { method: 'DELETE', path: '/grants/:id', params: id, response: z.object({ revoked: z.literal(true) }) },

  /** The people mentioned in a thread, each with how they stand: sees it by a role, has a share, or neither. */
  listConversationShare: {
    method: 'GET',
    path: '/conversation-grants',
    query: z.object({ conversationId: z.string().min(1) }),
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
    body: z.object({ conversationId: z.string().min(1), userIds: z.array(z.string().min(1)).min(1).max(20) }),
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
    body: z.object({
      entityType: DLP_ENTITY_TYPE,
      entityId: z.string().min(1),
      token: z.string().min(1).max(256),
      reason: z.string().trim().max(500).optional(),
      preview: z.boolean().optional(),
    }),
    response: z.object({
      outcome: z.enum(['created', 'pending', 'not_possible', 'preview']),
      request: z.object({ id: z.string(), status: z.string(), createdAt: dateish }).optional(),
      context: z.object({ type: z.enum(['CONVERSATION', 'CHANNEL', 'BOARD', 'WORKSPACE']), id: z.string() }).optional(),
    }),
  },
  /** DLP admins. Newest first. `pendingCount` is for the whole workspace, whatever the filter. */
  listAccessRequests: {
    method: 'GET',
    path: '/access-requests',
    query: z.object({
      status: z.enum(['PENDING', 'APPROVED', 'DENIED', 'CANCELLED']).optional(),
      requesterId: z.string().optional(),
      cursor: z.string().optional(),
      limit: z.string().optional(),
    }),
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
    body: z.object({ scopeType, scopeId: z.string().min(1), piiType, expiresAt: expiry }),
    response: z.object({ request: accessRequest, grant }),
  },
  /** DLP admins. 409 `{ code: 'ALREADY_DECIDED' }`. */
  denyAccessRequest: {
    method: 'POST',
    path: '/access-requests/:id/deny',
    params: id,
    body: z.object({ note: z.string().trim().max(500).optional() }),
    response: z.object({ request: accessRequest }),
  },
  /** The requester, while it is pending. 409 `{ code: 'ALREADY_DECIDED' }`. */
  cancelAccessRequest: { method: 'DELETE', path: '/access-requests/:id', params: id, response: z.object({ cancelled: z.literal(true) }) },

  listAudit: {
    method: 'GET',
    path: '/audit',
    query: z.object({
      from: z.string().optional(),
      to: z.string().optional(),
      actorUserId: z.string().optional(),
      entityId: z.string().optional(),
      decision: z.enum(['ALLOWED', 'DENIED']).optional(),
      cursor: z.string().optional(),
      limit: z.string().optional(),
    }),
    response: z.object({
      rows: z.array(auditRow),
      nextCursor: z.string().optional(),
    }),
  },

  status: {
    method: 'GET',
    path: '/status',
    response: z.object({
      mode: z.enum(['off', 'audit', 'enforce']),
      counts: z.record(z.string(), z.number()),
      oldestPendingSeconds: z.number(),
    }),
  },
});
