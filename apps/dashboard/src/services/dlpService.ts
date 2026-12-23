// DLP (hidden PII values): reveal a value, share a thread's values, and the admin calls
// (who may reveal, the reveal log, the scan status). Routes: packages/spec/src/contract/api/dlp.
//
// A revealed value is returned to the caller and kept nowhere else: nothing here caches, logs
// or stores a token or a value.
import { isAxiosError } from 'axios';
import { parseDlpToken } from '@xyne/shared';
import { apiInstance } from './clients/apiClient';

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
    if (isAxiosError(error) && error.response?.status === 429) {
      return { status: 'rate_limited' };
    }
    if (isAxiosError(error) && error.response?.status === 403) {
      return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
};

// ── Sharing a thread's hidden values with people mentioned in it ────────────────────────────

export interface DlpSharePerson {
  userId: string;
  /** Already sees every value of the thread by a role (its creator, a channel admin, …). */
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
}

export interface CreateDlpGrantInput {
  subjectType: 'USER' | 'GROUP';
  userId?: string;
  userGroupId?: string;
  scopeType: DlpGrantScopeType;
  scopeId: string;
  piiType: DlpGrantPiiType;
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

/** The `code` of an API error body (`GRANT_EXISTS`, `CANNOT_SHARE`, …), if it has one. */
export const dlpErrorCode = (error: unknown): string | undefined => {
  if (!isAxiosError(error)) {
    return undefined;
  }
  const code = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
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
}

export const getDlpStatus = async (): Promise<DlpStatus> => {
  const response = await apiInstance.get<DlpStatus>('/dlp/status');
  return response.data;
};
