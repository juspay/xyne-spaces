import { config } from '@/config/env';
import {
  LINKEDIN_API_ORIGIN,
  LINKEDIN_AUTHORIZE_URL,
  LINKEDIN_PAGE_SIZE,
  LINKEDIN_REQUEST_TIMEOUT_MS,
  LINKEDIN_TOKEN_URL,
} from './constants';

export class LinkedInApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly detail: string | undefined,
  ) {
    super(`LinkedIn API ${status}${code ? ` ${code}` : ''}${detail ? `: ${detail}` : ''}`);
    this.name = 'LinkedInApiError';
  }
}

/** The token is revoked or expired (REST 401), or the token endpoint refused the grant. */
export const isLinkedInAuthRejected = (e: unknown): boolean =>
  e instanceof LinkedInApiError && (e.status === 401 || (e.status === 400 && e.code === 'invalid_grant'));

export interface LinkedInTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope: string;
}

export interface LinkedInOrganization {
  id: string;
  urn: string;
  name: string;
}

export interface LinkedInNotification {
  notificationId?: number | string;
  action: string;
  sourcePost?: string;
  generatedActivity?: string;
  lastModifiedAt?: number;
}

export interface LinkedInComment {
  id: string;
  commentUrn?: string;
  actor: string;
  message?: { text?: string };
  created?: { time?: number };
  parentComment?: string;
  object?: string;
}

export interface LinkedInPost {
  id?: string;
  author?: string;
  commentary?: string;
  createdAt?: number;
}

const enc = encodeURIComponent;

async function send(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(LINKEDIN_REQUEST_TIMEOUT_MS) });
  if (res.ok) return res;
  let body: { code?: string; message?: string; error?: string; error_description?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    /* non-JSON error body */
  }
  // OAuth endpoints return {error, error_description}; REST endpoints return {code, message}.
  throw new LinkedInApiError(res.status, body.error ?? body.code, body.error_description ?? body.message);
}

const restHeaders = (accessToken: string) => ({
  authorization: `Bearer ${accessToken}`,
  'linkedin-version': config.LINKEDIN_API_VERSION,
  'x-restli-protocol-version': '2.0.0',
});

async function restGet<T>(accessToken: string, pathOrUrl: string): Promise<T> {
  const res = await send(new URL(pathOrUrl, LINKEDIN_API_ORIGIN).toString(), { headers: restHeaders(accessToken) });
  return (await res.json()) as T;
}

async function v2Get<T>(accessToken: string, path: string): Promise<T> {
  const res = await send(`${LINKEDIN_API_ORIGIN}${path}`, { headers: { authorization: `Bearer ${accessToken}` } });
  return (await res.json()) as T;
}

/** Pages with start/count (paging.links hrefs omit /rest and drop query params) until empty, total reached, or a short page. */
async function restGetAll<T>(accessToken: string, path: string): Promise<T[]> {
  const elements: T[] = [];
  const separator = path.includes('?') ? '&' : '?';
  for (;;) {
    const page = await restGet<{ elements?: T[]; paging?: { total?: number } }>(
      accessToken,
      `${path}${separator}start=${elements.length}&count=${LINKEDIN_PAGE_SIZE}`,
    );
    const pageElements = page.elements ?? [];
    if (pageElements.length === 0) return elements;
    elements.push(...pageElements);
    const total = page.paging?.total;
    if (typeof total === 'number' ? elements.length >= total : pageElements.length < LINKEDIN_PAGE_SIZE) {
      return elements;
    }
  }
}

async function tokenRequest(form: Record<string, string>): Promise<LinkedInTokenResponse> {
  const res = await send(LINKEDIN_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...form,
      client_id: config.LINKEDIN_CLIENT_ID,
      client_secret: config.LINKEDIN_CLIENT_SECRET,
    }),
  });
  return (await res.json()) as LinkedInTokenResponse;
}

// ── OAuth 2.0 ──────────────────────────────────────────────────────────────

export function buildLinkedInAuthorizationUrl({ state, redirectUri }: { state: string; redirectUri: string }): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: config.LINKEDIN_CLIENT_ID,
    redirect_uri: redirectUri,
    state,
    scope: config.LINKEDIN_SCOPES,
  });
  // LinkedIn expects the scope list space-delimited as %20, not the form encoding's '+'.
  return `${LINKEDIN_AUTHORIZE_URL}?${query.toString().replace(/\+/g, '%20')}`;
}

export function exchangeLinkedInCode({ code, redirectUri }: { code: string; redirectUri: string }): Promise<LinkedInTokenResponse> {
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
}

export function refreshLinkedInToken(refreshToken: string): Promise<LinkedInTokenResponse> {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
}

// ── Member / organizations ─────────────────────────────────────────────────

export async function getLinkedInMember(accessToken: string): Promise<{ id: string; urn: string; name: string }> {
  try {
    const me = await v2Get<{ id: string; localizedFirstName?: string; localizedLastName?: string }>(
      accessToken,
      '/v2/me',
    );
    const name = [me.localizedFirstName, me.localizedLastName].filter(Boolean).join(' ');
    return { id: me.id, urn: `urn:li:person:${me.id}`, name };
  } catch (error) {
    // Without r_basicprofile (openid/profile scopes) /v2/me is forbidden; OIDC userinfo still answers.
    if (!(error instanceof LinkedInApiError && error.status === 403)) throw error;
  }
  const info = await v2Get<{ sub: string; name?: string }>(accessToken, '/v2/userinfo');
  return { id: info.sub, urn: `urn:li:person:${info.sub}`, name: info.name ?? '' };
}

export async function getLinkedInOrganizationName(accessToken: string, organizationId: string): Promise<string> {
  const org = await restGet<{ localizedName?: string; vanityName?: string }>(
    accessToken,
    `/rest/organizations/${enc(organizationId)}`,
  );
  return org.localizedName ?? org.vanityName ?? organizationId;
}

export async function listLinkedInAdminOrganizations(accessToken: string): Promise<LinkedInOrganization[]> {
  const acls = await restGetAll<{ organization?: string; organizationTarget?: string }>(
    accessToken,
    '/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED',
  );
  const urns = [
    ...new Set(acls.map((acl) => acl.organization ?? acl.organizationTarget).filter((urn): urn is string => !!urn)),
  ];
  return Promise.all(
    urns.map(async (urn) => {
      const id = urn.slice(urn.lastIndexOf(':') + 1);
      return { id, urn, name: await getLinkedInOrganizationName(accessToken, id) };
    }),
  );
}

// ── Notifications / comments / posts ───────────────────────────────────────

export function listLinkedInNotifications(
  accessToken: string,
  organizationUrn: string,
  range: { start: number; end: number },
): Promise<LinkedInNotification[]> {
  return restGetAll<LinkedInNotification>(
    accessToken,
    `/rest/organizationalEntityNotifications?q=criteria&organizationalEntity=${enc(organizationUrn)}` +
      `&actions=List(COMMENT,SHARE_MENTION)&timeRange=(start:${range.start},end:${range.end})`,
  );
}

export function getLinkedInComment(accessToken: string, threadUrn: string, commentId: string): Promise<LinkedInComment> {
  return restGet<LinkedInComment>(accessToken, `/rest/socialActions/${enc(threadUrn)}/comments/${enc(commentId)}`);
}

export function getLinkedInPost(accessToken: string, postUrn: string): Promise<LinkedInPost> {
  return restGet<LinkedInPost>(accessToken, `/rest/posts/${enc(postUrn)}`);
}

export async function createLinkedInComment(
  accessToken: string,
  params: { actorUrn: string; targetUrn: string; objectUrn: string; text: string; parentCommentUrn?: string },
): Promise<{ id?: string; commentUrn?: string }> {
  const res = await send(`${LINKEDIN_API_ORIGIN}/rest/socialActions/${enc(params.targetUrn)}/comments`, {
    method: 'POST',
    headers: { ...restHeaders(accessToken), 'content-type': 'application/json' },
    body: JSON.stringify({
      actor: params.actorUrn,
      object: params.objectUrn,
      message: { text: params.text },
      ...(params.parentCommentUrn && { parentComment: params.parentCommentUrn }),
    }),
  });
  const text = await res.text();
  const body = (text ? JSON.parse(text) : {}) as { id?: string; commentUrn?: string };
  return { id: body.id ?? res.headers.get('x-restli-id') ?? undefined, commentUrn: body.commentUrn };
}

/** urn:li:comment:(<threadUrn>,<commentId>) → its parts. */
export function parseLinkedInCommentUrn(urn: string): { threadUrn: string; commentId: string } | null {
  const match = /^urn:li:comment:\((.+),([^,()]+)\)$/.exec(urn);
  if (!match) return null;
  const threadUrn = match[1].trim();
  return {
    threadUrn: threadUrn.startsWith('activity:') ? `urn:li:${threadUrn}` : threadUrn,
    commentId: match[2].trim(),
  };
}
