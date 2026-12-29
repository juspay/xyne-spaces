/**
 * A desk mailbox's Gmail API through the egress gateway, with its tokens sealed: the access token goes as
 * a sealed `Authorization` part (opened only inside the seal), a 401 refreshes it through the gateway
 * (refreshGoogleAccessToken) and the new one is stored sealed. Every answer's strings come back encrypted
 * for the backend's lane; the backend reads only facts of them (a gateway answer contract per call), or
 * a sealed value it stores without reading. There is no other way: the backend never holds a Gmail
 * token or a Gmail answer as text.
 */
import type { FieldFacts, GatewayAnswerName, UnreadableString } from '@xyne/spec';
import { sendExternal, unreadableText, type ExternalResponse } from '@/services/encryption/egress';
import { answerFact, gatewayAnswerFacts, gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';

/** Moved next to answerFact (callAi/gatewayLlm); re-exported for the Gmail callers. */
export { answerItems } from '@/services/callAi/gatewayLlm';
import { refreshGoogleAccessToken } from '@/services/googleOAuth';
import { ExternalSourceRepository, sealedOAuthTokenColumns } from '@/database/repositories/externalSourceRepository';
import { runWithScopeParent } from '@/services/scopeContext';
import { logger } from '@/utils/logger';

const TAG = '[DeskGmailApi]';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_TIMEOUT_MS = 60_000;

/** The mailbox a call is for: its sealed tokens and the workspace they are sealed under. */
export interface DeskGmailMailbox {
  /** Absent before the source is stored (the connect): a refreshed token is then not saved. */
  sourceId?: string;
  workspaceId: string;
  accessToken: UnreadableString | null;
  refreshToken: UnreadableString | null;
}

/** A Gmail call that failed: its status, and Google's error status and reasons (facts), never its message. */
export class GmailApiError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
    readonly googleStatus?: string,
    readonly reasons: string[] = [],
  ) {
    super(`Gmail ${operation} failed (${status}${googleStatus ? ` ${googleStatus}` : ''}${reasons.length ? ` ${reasons.join(',')}` : ''})`);
  }
}

export interface GmailCall {
  method?: 'GET' | 'POST';
  /** Under users/me: `/history`, `/messages/{id}`, `/watch`. */
  path: string;
  /** Another Google API of the same token (People): the full URL, in place of `path`. */
  url?: string;
  query?: Record<string, string | string[] | undefined>;
  /** JSON; may hold sealed values (a sealed `raw`), opened inside the seal. */
  body?: unknown;
  /** The answer's contract; null when nothing of the answer is read (stop). */
  answer: GatewayAnswerName | null;
  /** The answer comes back as one sealed text (a whole message), wrapped as `{ text }` for its contract. */
  replyAsText?: boolean;
  /** The answer's base64url field comes back as a transit file container (`body.file`, `body.size`). */
  replyFile?: string;
  operation: string;
}

export interface GmailAnswer {
  facts: Record<string, FieldFacts>;
  sealed: Record<string, UnreadableString>;
  /** The answer as it came: strings encrypted, numbers and booleans as they are. */
  body: Record<string, unknown>;
}

function urlOf(call: GmailCall): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(call.query ?? {})) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  const qs = query.toString();
  return `${call.url ?? `${GMAIL_API}${call.path}`}${qs ? `?${qs}` : ''}`;
}

async function errorOf(call: GmailCall, response: ExternalResponse): Promise<GmailApiError> {
  if (response.body === null || typeof response.body !== 'object') return new GmailApiError(call.operation, response.status);
  const facts = await gatewayAnswerFacts('googleApiError', response, '');
  const reasons = Object.keys(facts)
    .filter((path) => /^error\.errors\[\d+\]\.reason$/.test(path))
    .map((path) => answerFact(facts, path, 'externalId'))
    .filter((reason): reason is string => !!reason);
  return new GmailApiError(call.operation, response.status, answerFact(facts, 'error.status', 'externalId'), reasons);
}

/** Runs `fn` with the mailbox's source as the record its calls are for, once the source is stored. */
function forMailbox<T>(mailbox: DeskGmailMailbox, fn: () => Promise<T>): Promise<T> {
  return mailbox.sourceId ? runWithScopeParent({ kind: 'source', id: mailbox.sourceId }, fn) : fn();
}

async function send(mailbox: DeskGmailMailbox, call: GmailCall, accessToken: UnreadableString): Promise<ExternalResponse> {
  const url = urlOf(call);
  const method = call.method ?? 'GET';
  return forMailbox(mailbox, () => sendExternal({
    direct: { url, method, headers: { Authorization: unreadableText`Bearer ${accessToken}` } },
    // A GET sends none; the seal takes JSON (as googleMeetApi).
    body: call.body ?? {},
    ...(call.replyAsText && { replyAsText: true }),
    ...(call.replyFile && { replyFile: { field: call.replyFile } }),
    workspaceId: mailbox.workspaceId,
    timeoutMs: GMAIL_TIMEOUT_MS,
    operation: `gmail.${call.operation}`,
  }));
}

/** A new access token for the mailbox, through the gateway, stored sealed when the source exists. */
async function refreshed(mailbox: DeskGmailMailbox): Promise<UnreadableString> {
  if (!mailbox.refreshToken) throw new GmailApiError('token refresh', 401, 'NO_REFRESH_TOKEN');
  const refreshToken = mailbox.refreshToken;
  const tokens = await forMailbox(mailbox, () => refreshGoogleAccessToken(refreshToken, mailbox.workspaceId));
  if (!tokens.accessToken) throw new GmailApiError('token refresh', 401, 'NO_ACCESS_TOKEN');
  mailbox.accessToken = tokens.accessToken;
  if (tokens.refreshToken) mailbox.refreshToken = tokens.refreshToken;
  if (mailbox.sourceId) {
    await new ExternalSourceRepository().update(mailbox.sourceId, sealedOAuthTokenColumns(tokens));
    logger.info(`${TAG} access token refreshed and stored sealed`, { sourceId: mailbox.sourceId });
  }
  return tokens.accessToken;
}

/**
 * A fresh access token for the mailbox (through the gateway, stored sealed), for a sender that is not a Gmail call
 * here (the egress gateway's `mail` target, which takes the sealed token and opens it inside the seal).
 */
export function freshAccessToken(mailbox: DeskGmailMailbox): Promise<UnreadableString> {
  return refreshed(mailbox);
}

/**
 * One Gmail call for the mailbox: a 401 refreshes the token once and calls again. Throws GmailApiError
 * for any other failure (its status, Google's error status and reasons).
 */
export async function gmailCall(mailbox: DeskGmailMailbox, call: GmailCall): Promise<GmailAnswer> {
  let response = await send(mailbox, call, mailbox.accessToken ?? (await refreshed(mailbox)));
  if (response.status === 401) response = await send(mailbox, call, await refreshed(mailbox));
  if (response.status < 200 || response.status >= 300) throw await errorOf(call, response);
  if (!call.answer) {
    // A file answer is a container only the encryption service opens: kept as it came.
    const body = call.replyFile && response.body !== null && typeof response.body === 'object' ? (response.body as Record<string, unknown>) : {};
    return { facts: {}, sealed: {}, body };
  }
  const shaped = call.replyAsText ? { ...response, body: { text: response.body } } : response;
  const { facts, sealed } = await gatewayAnswerUnreadable(call.answer, shaped, mailbox.workspaceId);
  const body = shaped.body !== null && typeof shaped.body === 'object' ? (shaped.body as Record<string, unknown>) : {};
  return { facts, sealed, body };
}
