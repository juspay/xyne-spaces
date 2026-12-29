/**
 * Google's OAuth token endpoint through the egress gateway. The backend never holds a Google token as text: the token
 * answer comes back sealed (gateway answer `googleOAuthToken`) and is stored in ExternalSource's sealed columns; the
 * ID token is read only as checked facts (`verifiedIdToken`, its RS256 signature against Google's keys, checked by the
 * transformer); a refresh sends the sealed refresh token in the body, opened inside the seal.
 */
import { config } from '@/config/env';
import type { ExtractorParams, UnreadableString, VerifiedIdToken } from '@xyne/spec';
import { sendExternal, type ExternalResponse } from '@/services/encryption/egress';
import { answerFact, answerItems, gatewayAnswerFacts, gatewayAnswerUnreadable, type GatewayAnswerOptions } from '@/services/callAi/gatewayLlm';
import { logger } from '@/utils/logger';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Google's ID token signing keys (JWKS), public: fetched through the egress gateway, read as facts (googleSigningKeys). */
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'] as const;
/** How long the signing keys are kept. */
const KEYS_TTL_MS = 60 * 60 * 1000;
/** A token that did not verify refetches the keys (a key Google rotated in), at most this often. */
const KEYS_REFETCH_MIN_MS = 60 * 1000;

let cachedKeys: { keys: Record<string, unknown>[]; fetchedAt: number } | null = null;
/** The fetch in flight: concurrent sign-ins on a cold cache share one. */
let fetchingKeys: Promise<Record<string, unknown>[]> | null = null;

/** Google's signing keys; `fresh`: refetched unless fetched in the last minute (a token did not verify). */
async function googleSigningKeys(fresh = false): Promise<Record<string, unknown>[]> {
  if (cachedKeys && Date.now() - cachedKeys.fetchedAt < (fresh ? KEYS_REFETCH_MIN_MS : KEYS_TTL_MS)) return cachedKeys.keys;
  fetchingKeys ??= fetchGoogleSigningKeys().finally(() => {
    fetchingKeys = null;
  });
  return fetchingKeys;
}

async function fetchGoogleSigningKeys(): Promise<Record<string, unknown>[]> {
  const response = await sendExternal({
    direct: { url: GOOGLE_CERTS_URL, method: 'GET' },
    body: {},
    timeoutMs: 10_000,
    operation: 'google.oauth.signing-keys',
    // Public keys, fetched for no workspace and no user (a sign-in's check needs them before anyone is signed in).
    noScope: true,
  });
  if (response.status < 200 || response.status >= 300) throw new Error(`Google signing keys: ${response.status}`);
  // factsOnly: public values, no workspace key is used.
  const facts = await gatewayAnswerFacts('googleSigningKeys', response, '', undefined, { noScope: true });
  const keys = answerItems(response.body, 'keys').flatMap(({ path }) => {
    const key = {
      kid: answerFact(facts, `${path}.kid`, 'externalId'),
      alg: answerFact(facts, `${path}.alg`, 'externalId'),
      kty: answerFact(facts, `${path}.kty`, 'externalId'),
      n: answerFact(facts, `${path}.n`, 'pageToken'),
      e: answerFact(facts, `${path}.e`, 'pageToken'),
    };
    return key.kid && key.kty && key.n && key.e ? [key as Record<string, unknown>] : [];
  });
  if (keys.length === 0) throw new Error('Google signing keys: none in the answer');
  cachedKeys = { keys, fetchedAt: Date.now() };
  return keys;
}

/** Whether a token answer carried an ID token (its key is visible; its value is sealed). */
function hasIdToken(response: ExternalResponse): boolean {
  const body = response.body;
  return body !== null && typeof body === 'object' && (body as Record<string, unknown>).id_token !== undefined;
}

/**
 * The error for a token endpoint answer that is not 2xx: its status, and Google's error code read as a fact (never
 * its description), so `invalid_grant` (access revoked, refresh token expired) reaches the permanent-auth checks
 * (GmailWatchProvider.isPermanentAuthError, isPermanentCalendarAuthError) and the source is marked disconnected.
 * `options.noScope` for a sign-in's answer.
 */
async function tokenEndpointError(response: ExternalResponse, operation: string, options: GatewayAnswerOptions = {}): Promise<Error> {
  let code: string | undefined;
  if (response.body !== null && typeof response.body === 'object') {
    // factsOnly: nothing of the answer is kept; no workspace key is used.
    const facts = await gatewayAnswerFacts('googleSignInToken', response, '', undefined, options).catch(() => ({}));
    code = answerFact(facts, 'error', 'externalId');
  }
  return new Error(`Google token endpoint answered ${response.status}${code ? ` ${code}` : ''} (${operation})`);
}

/** The `extractorParams` a Google ID token's `verifiedIdToken` fact is checked with, for the client ids in `audience`. */
export async function googleIdTokenParams(audience: readonly string[] = [config.email.clientId], freshKeys = false): Promise<ExtractorParams> {
  return { verifiedIdToken: { keys: await googleSigningKeys(freshKeys), audience: audience.filter(Boolean), issuers: GOOGLE_ISSUERS } };
}

/**
 * The check's params with newly fetched keys, for one more check of an ID token that did not verify (a key Google
 * rotated in since the keys were fetched). Best effort: null when the keys were fetched less than a minute ago (the
 * same keys would fail again) or cannot be fetched, and the caller keeps its first result. A connect that never reads
 * the ID token is not failed by it.
 */
async function freshKeyParams(audience?: readonly string[]): Promise<ExtractorParams | null> {
  if (cachedKeys && Date.now() - cachedKeys.fetchedAt < KEYS_REFETCH_MIN_MS) return null;
  return googleIdTokenParams(audience, true).catch(() => null);
}

/** A token answer as the backend holds it: tokens sealed, the ID token's identity only when it checked out. */
export interface GoogleTokens {
  accessToken: UnreadableString | null;
  /** Only on a code exchange with offline access (Google sends none on a refresh). */
  refreshToken: UnreadableString | null;
  accessTokenExpiry: Date | undefined;
  /** The ID token's identity, checked (verifiedIdToken); null when there is no ID token or it did not check out. */
  identity: VerifiedIdToken | null;
}

/**
 * One call to Google's token endpoint through the egress gateway (sendExternal): the body's sealed values (a refresh
 * token) opened inside the seal, the answer read as `googleOAuthToken` (tokens sealed for `workspaceId`).
 */
async function googleTokenCall(body: Record<string, unknown>, workspaceId: string, audience: readonly string[] | undefined, operation: string): Promise<GoogleTokens> {
  const response = await sendExternal({
    direct: { url: GOOGLE_TOKEN_URL, method: 'POST' },
    body,
    workspaceId,
    timeoutMs: 15_000,
    operation,
  });
  if (response.status < 200 || response.status >= 300) throw await tokenEndpointError(response, operation);
  let { facts, sealed } = await gatewayAnswerUnreadable('googleOAuthToken', response, workspaceId, await googleIdTokenParams(audience));
  if (!facts.id_token?.verifiedIdToken && hasIdToken(response)) {
    // Maybe signed with a key Google rotated in since the keys were fetched: check once more with new keys (best effort).
    const fresh = await freshKeyParams(audience);
    const again = fresh && (await gatewayAnswerUnreadable('googleOAuthToken', response, workspaceId, fresh).catch(() => null));
    if (again) ({ facts, sealed } = again);
    if (!facts.id_token?.verifiedIdToken) logger.warn('[google-oauth] ID token did not verify (signature, issuer, audience or expiry)', { operation });
  }
  const expiresIn = (response.body as { expires_in?: unknown } | null)?.expires_in;
  return {
    accessToken: sealed.access_token ?? null,
    refreshToken: sealed.refresh_token ?? null,
    accessTokenExpiry: typeof expiresIn === 'number' ? new Date(Date.now() + expiresIn * 1000) : undefined,
    identity: facts.id_token?.verifiedIdToken ?? null,
  };
}

/** An authorization code for tokens (a calendar, contacts, mailbox or Drive connect), through the gateway. */
export function exchangeGoogleCode(params: {
  code: string;
  redirectUri: string;
  codeVerifier?: string;
  workspaceId: string;
  /** The client ids the ID token may be for (default: the connect client, GOOGLE_CLIENT_ID). */
  audience?: readonly string[];
}): Promise<GoogleTokens> {
  return googleTokenCall(
    {
      grant_type: 'authorization_code',
      code: params.code,
      client_id: config.email.clientId,
      client_secret: config.email.clientSecret,
      redirect_uri: params.redirectUri,
      ...(params.codeVerifier ? { code_verifier: params.codeVerifier } : {}),
    },
    params.workspaceId,
    params.audience,
    'google.oauth.code',
  );
}

/**
 * A Google sign-in's code for the user's checked identity, through the gateway: the ID token is checked by the
 * transformer (signature, issuer, audience, expiry) and every token is dropped (`googleSignInToken`, factsOnly), so
 * a sign-in keeps no Google token. Null when Google sends no ID token or it does not check out.
 */
export async function signInWithGoogleCode(params: {
  code: string;
  /** '' for a mobile app's serverAuthCode. */
  redirectUri: string;
  codeVerifier?: string;
  /** The client ids the ID token may be for (web, and iOS for the mobile app). */
  audience: readonly string[];
}): Promise<VerifiedIdToken | null> {
  const response = await sendExternal({
    direct: { url: GOOGLE_TOKEN_URL, method: 'POST' },
    body: {
      grant_type: 'authorization_code',
      code: params.code,
      client_id: config.email.clientId,
      client_secret: config.email.clientSecret,
      redirect_uri: params.redirectUri,
      ...(params.codeVerifier ? { code_verifier: params.codeVerifier } : {}),
    },
    timeoutMs: 15_000,
    operation: 'google.oauth.sign-in',
    // No one is signed in yet: the exchange is for no workspace and no user.
    noScope: true,
  });
  if (response.status < 200 || response.status >= 300) throw await tokenEndpointError(response, 'google.oauth.sign-in', { noScope: true });
  // factsOnly: no workspace key is used, so none is named.
  let facts = await gatewayAnswerFacts('googleSignInToken', response, '', await googleIdTokenParams(params.audience), { noScope: true });
  if (!facts.id_token?.verifiedIdToken && hasIdToken(response)) {
    // Maybe signed with a key Google rotated in since the keys were fetched: check once more with new keys (best effort).
    const fresh = await freshKeyParams(params.audience);
    if (fresh) facts = await gatewayAnswerFacts('googleSignInToken', response, '', fresh, { noScope: true }).catch(() => facts);
    // Told apart from "no ID token" (the callers log that): this is where a forged token would show.
    if (!facts.id_token?.verifiedIdToken) logger.warn('[google-oauth] Google sign-in: the ID token did not verify (signature, issuer, audience or expiry)');
  }
  return facts.id_token?.verifiedIdToken ?? null;
}

/**
 * A new access token from a refresh token (sealed, from ExternalSource.refreshToken, or a legacy one still in
 * `credentials`), through the gateway. The new access token comes back sealed.
 */
export function refreshGoogleAccessToken(refreshToken: UnreadableString | string, workspaceId: string): Promise<GoogleTokens> {
  return googleTokenCall(
    { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: config.email.clientId, client_secret: config.email.clientSecret },
    workspaceId,
    undefined,
    'google.oauth.refresh',
  );
}
