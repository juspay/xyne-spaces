// DLP (hidden PII values): reveal a value, share a thread's values, and the admin calls
// (who may reveal, the reveal log, the scan status). Routes: packages/spec/src/contract/api/dlp.
//
// A revealed value is returned to the caller and kept nowhere else: nothing here caches, logs
// or stores a token or a value.
import { parseDlpToken } from '@xyne/shared';
import { apiInstance } from './clients/apiClient';
import { dlpErrorCode, dlpErrorStatus } from './dlpError';

export { dlpErrorCode };

export type DlpRevealResult =
  | { status: 'revealed'; value: string }
  /** No default role and no grant, or the token is not genuine. The server gives no detail. */
  | { status: 'denied' }
  /** Too many reveals in a short time. */
  | { status: 'rate_limited' }
  /** The DLP service could not be reached, or the request failed. */
  | { status: 'unavailable' };

type RevealResponse = {
  results: Array<{ token: string; value?: string; error?: 'not_authorized' }>;
};

/**
 * The real value behind one token. The right to see it is decided on the row the token was
 * created in, which the token names, so that row is the entity sent with the request.
 */
export const revealDlpToken = async (token: string): Promise<DlpRevealResult> => {
  const parsed = parseDlpToken(token);
  if (!parsed) {
    return { status: 'denied' };
  }
  try {
    const response = await apiInstance.post<RevealResponse>('/dlp/reveal', {
      entityType: parsed.originType,
      entityId: parsed.originId,
      tokens: [token],
    });
    const result = response.data.results.find(entry => entry.token === token);
    return typeof result?.value === 'string'
      ? { status: 'revealed', value: result.value }
      : { status: 'denied' };
  } catch (error) {
    const status = dlpErrorStatus(error);
    if (status === 429) {
      return { status: 'rate_limited' };
    }
    // No signed-in session to seal the value to: asking for access would not help.
    if (status === 403 && dlpErrorCode(error) !== 'SESSION_REQUIRED') {
      return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
};

// ── Sharing a thread's hidden values with people mentioned in it ────────────────────────────

export interface DlpSharePerson {
  userId: string;
  /** Already sees every value of the thread by a role (its creator, the people on its ticket, …). */
  hasAccessByRole: boolean;
  /** Set when the thread is already shared with this person. */
  grantId?: string;
  sharedBy?: string;
  sharedAt?: string;
}
export interface DlpConversationShare {
  canShare: boolean;
  people: DlpSharePerson[];
}

export const getConversationShare = async (
  conversationId: string,
): Promise<DlpConversationShare> => {
  const response = await apiInstance.get<DlpConversationShare>('/dlp/conversation-grants', {
    params: { conversationId },
  });
  return response.data;
};

export const shareConversationValues = async (
  conversationId: string,
  userIds: string[],
): Promise<void> => {
  await apiInstance.post('/dlp/conversation-grants', { conversationId, userIds });
};

export const unshareConversationValues = async (grantId: string): Promise<void> => {
  await apiInstance.delete(`/dlp/conversation-grants/${encodeURIComponent(grantId)}`);
};

/** What a failed "remove share" means: a share that is already gone counts as done. */
export const unshareFailure = (code: string | undefined): 'done' | 'forbidden' | 'failed' => {
  if (code === 'GRANT_NOT_FOUND') {
    return 'done';
  }
  return code === 'CANNOT_UNSHARE' ? 'forbidden' : 'failed';
};

// ── Admin: who may reveal, the reveal log, the scan status ─────────────────────────────────

export const DLP_GRANT_PII_TYPES = ['ALL', 'PAN', 'AADHAAR', 'PHONE', 'EMAIL', 'UPI'] as const;
export type DlpGrantPiiType = (typeof DLP_GRANT_PII_TYPES)[number];
export const DLP_GRANT_SCOPE_TYPES = [
  'WORKSPACE',
  'PROJECT',
  'BOARD',
  'CHANNEL',
  'CONVERSATION',
] as const;
export type DlpGrantScopeType = (typeof DLP_GRANT_SCOPE_TYPES)[number];

export interface DlpGrant {
  id: string;
  subjectType: 'USER' | 'GROUP';
  userId: string | null;
  userGroupId: string | null;
  scopeType: DlpGrantScopeType;
  scopeId: string;
  piiType: string;
  /** ADMIN: given on the admin page. MENTION: a share from a thread. */
  source: string;
  createdBy: string;
  createdAt: string;
  revokedAt: string | null;
  /** A user id, or `system` for an automatic revocation. */
  revokedBy: string | null;
  revokeReason: string | null;
  /** The optional end date: from then on the access gives nothing. Null = until revoked. */
  expiresAt: string | null;
}

export interface CreateDlpGrantInput {
  subjectType: 'USER' | 'GROUP';
  userId?: string;
  userGroupId?: string;
  scopeType: DlpGrantScopeType;
  scopeId: string;
  piiType: DlpGrantPiiType;
  /** ISO date-time, in the future. Absent = until revoked. */
  expiresAt?: string;
}

export const listDlpGrants = async (includeRevoked: boolean): Promise<DlpGrant[]> => {
  const response = await apiInstance.get<{ grants: DlpGrant[] }>('/dlp/grants', {
    params: { includeRevoked: includeRevoked ? 'true' : 'false' },
  });
  return response.data.grants;
};

export const createDlpGrant = async (input: CreateDlpGrantInput): Promise<DlpGrant> => {
  const response = await apiInstance.post<{ grant: DlpGrant }>('/dlp/grants', input);
  return response.data.grant;
};

export const revokeDlpGrant = async (grantId: string): Promise<void> => {
  await apiInstance.delete(`/dlp/grants/${encodeURIComponent(grantId)}`);
};

export interface DlpAuditRow {
  id: string;
  actorUserId: string;
  entityType: string;
  entityId: string;
  /** The id part of the token only, never the token. */
  tokenId: string;
  piiType: string | null;
  decision: string;
  basis: string | null;
  grantId: string | null;
  denyReason: string | null;
  createdAt: string;
}
export interface DlpAuditPage {
  rows: DlpAuditRow[];
  nextCursor?: string;
}

export const listDlpAudit = async (params: {
  decision?: 'ALLOWED' | 'DENIED';
  actorUserId?: string;
  cursor?: string;
  limit?: number;
}): Promise<DlpAuditPage> => {
  const response = await apiInstance.get<DlpAuditPage>('/dlp/audit', {
    params: {
      ...(params.decision && { decision: params.decision }),
      ...(params.actorUserId && { actorUserId: params.actorUserId }),
      ...(params.cursor && { cursor: params.cursor }),
      limit: String(params.limit ?? 50),
    },
  });
  return response.data;
};

export interface DlpStatus {
  mode: 'off' | 'audit' | 'enforce';
  /** Rows per scan status (PENDING, TOKENIZED, FAILED, …). */
  counts: Record<string, number>;
  oldestPendingSeconds: number;
  /** How far behind the check for text with no scan record is. Older text has all been checked. */
  sweepLagSeconds: number;
}

export const getDlpStatus = async (): Promise<DlpStatus> => {
  const response = await apiInstance.get<DlpStatus>('/dlp/status');
  return response.data;
};

// ── Asking for access to a hidden value, and deciding such requests (admins) ────────────────

/**
 * What asking for access came to. `not_possible` carries no reason, as a refused reveal carries
 * none: the user can already see the value, cannot open the row, or the token is not genuine.
 * `reason_has_pii`: the reason itself holds personal data and must be reworded. `unavailable`:
 * the reason could not be checked right now, so nothing was created.
 */
export type DlpAccessRequestOutcome =
  | 'created'
  | 'pending'
  | 'not_possible'
  | 'reason_has_pii'
  | 'unavailable'
  | 'rate_limited'
  | 'failed';

export interface DlpAccessRequestResult {
  outcome: DlpAccessRequestOutcome;
  /** The new request's id (`created`) or the waiting one's (`pending`): what a cancel names. */
  requestId?: string;
}

/** Where a request would ask for access: the row's thread, else its channel, board or workspace. */
export interface DlpAccessRequestContext {
  type: DlpAccessRequestContextType;
  id: string;
}

/** The outcome an error answer of `POST /dlp/access-requests` stands for. */
export const accessRequestErrorOutcome = (
  status: number | undefined,
  code: string | undefined,
): DlpAccessRequestOutcome => {
  if (status === 429) {
    return 'rate_limited';
  }
  if (code === 'REASON_HAS_PII') {
    return 'reason_has_pii';
  }
  if (code === 'DLP_UNAVAILABLE' || status === 503) {
    return 'unavailable';
  }
  return 'failed';
};

type AccessRequestAnswer = {
  outcome: 'created' | 'pending' | 'not_possible' | 'preview';
  request?: { id: string };
  context?: DlpAccessRequestContext;
};

const postAccessRequest = async (
  token: string,
  extra: { reason: string } | { preview: true },
): Promise<AccessRequestAnswer | DlpAccessRequestOutcome> => {
  const parsed = parseDlpToken(token);
  if (!parsed) {
    return 'not_possible';
  }
  try {
    const response = await apiInstance.post<AccessRequestAnswer>('/dlp/access-requests', {
      entityType: parsed.originType,
      entityId: parsed.originId,
      // A list of one, the same shape the reveal call sends.
      tokens: [token],
      ...extra,
    });
    return response.data;
  } catch (error) {
    return accessRequestErrorOutcome(dlpErrorStatus(error), dlpErrorCode(error));
  }
};

/** Asks a DLP admin for access to the value behind one token. The row sent is the token's origin. */
export const requestDlpAccess = async (
  token: string,
  reason: string,
): Promise<DlpAccessRequestResult> => {
  const answer = await postAccessRequest(token, { reason: reason.trim() });
  if (typeof answer === 'string') {
    return { outcome: answer };
  }
  return {
    outcome: answer.outcome === 'preview' ? 'failed' : answer.outcome,
    ...(answer.request?.id && { requestId: answer.request.id }),
  };
};

/**
 * Before the form is shown: the place a request would ask for, so the form can name it. Nothing
 * is created. `pending` and `not_possible` mean there is nothing to ask.
 */
export const previewDlpAccessRequest = async (
  token: string,
): Promise<
  | { outcome: 'preview'; context: DlpAccessRequestContext }
  | { outcome: Exclude<DlpAccessRequestOutcome, 'created' | 'reason_has_pii'>; requestId?: string }
> => {
  const answer = await postAccessRequest(token, { preview: true });
  if (typeof answer === 'string') {
    return { outcome: answer === 'created' || answer === 'reason_has_pii' ? 'failed' : answer };
  }
  if (answer.outcome === 'preview' && answer.context) {
    return { outcome: 'preview', context: answer.context };
  }
  if (answer.outcome === 'pending' || answer.outcome === 'not_possible') {
    return {
      outcome: answer.outcome,
      ...(answer.request?.id && { requestId: answer.request.id }),
    };
  }
  return { outcome: 'failed' };
};

export const DLP_ACCESS_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'DENIED', 'CANCELLED'] as const;
export type DlpAccessRequestStatus = (typeof DLP_ACCESS_REQUEST_STATUSES)[number];
export type DlpAccessRequestContextType = Exclude<DlpGrantScopeType, 'PROJECT'>;

export interface DlpAccessRequest {
  id: string;
  requesterId: string;
  entityType: string;
  entityId: string;
  /** The id part of the token only, never the token. */
  tokenId: string;
  piiType: string;
  /** Where the row belongs: its thread, else its channel, else its board, else the workspace. */
  contextType: DlpAccessRequestContextType;
  contextId: string;
  /** The row's channel and ticket, when it has them: to name the place and link to it. */
  channelId: string | null;
  ticketId: string | null;
  /** The path that opens the ticket, thread or channel, built by the backend as for notifications. */
  link?: string | null;
  reason: string;
  status: DlpAccessRequestStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  grantId: string | null;
  createdAt: string;
}
export interface DlpAccessRequestPage {
  requests: DlpAccessRequest[];
  nextCursor?: string;
  /** Pending requests in the whole workspace, whatever the filter. */
  pendingCount: number;
}

export const listDlpAccessRequests = async (params: {
  status?: DlpAccessRequestStatus;
  requesterId?: string;
  cursor?: string;
  limit?: number;
}): Promise<DlpAccessRequestPage> => {
  const response = await apiInstance.get<DlpAccessRequestPage>('/dlp/access-requests', {
    params: {
      ...(params.status && { status: params.status }),
      ...(params.requesterId && { requesterId: params.requesterId }),
      ...(params.cursor && { cursor: params.cursor }),
      limit: String(params.limit ?? 50),
    },
  });
  return response.data;
};

export const approveDlpAccessRequest = async (
  requestId: string,
  grant: {
    scopeType: DlpGrantScopeType;
    scopeId: string;
    piiType: DlpGrantPiiType;
    expiresAt?: string;
  },
): Promise<{ request: DlpAccessRequest; grant: DlpGrant }> => {
  const response = await apiInstance.post<{ request: DlpAccessRequest; grant: DlpGrant }>(
    `/dlp/access-requests/${encodeURIComponent(requestId)}/approve`,
    grant,
  );
  return response.data;
};

export const denyDlpAccessRequest = async (
  requestId: string,
  note?: string,
): Promise<DlpAccessRequest> => {
  const trimmed = note?.trim();
  const response = await apiInstance.post<{ request: DlpAccessRequest }>(
    `/dlp/access-requests/${encodeURIComponent(requestId)}/deny`,
    trimmed ? { note: trimmed } : {},
  );
  return response.data.request;
};

/** The requester takes back a request that is still pending. */
export const cancelDlpAccessRequest = async (requestId: string): Promise<void> => {
  await apiInstance.delete(`/dlp/access-requests/${encodeURIComponent(requestId)}`);
};
