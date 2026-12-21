/**
 * Google's OAuth token endpoint through the egress gateway. The backend never holds a Google token as text: the token
 * answer comes back sealed (gateway answer `googleOAuthToken`) and is stored in ExternalSource's sealed columns; the
 * ID token is read only as checked facts (`verifiedIdToken`, its RS256 signature against Google's keys, checked by the
 * transformer); a refresh sends the sealed refresh token in the body, opened inside the seal.
 */
import { config } from '@/config/env';
import type { ExtractorParams, UnreadableString, VerifiedIdToken } from '@xyne/spec';
import { sendExternal } from '@/services/encryption/egress';
import { gatewayAnswerFacts, gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Google's ID token signing keys (JWKS), public: fetched here as `verifyIdToken` did, never through the gateway. */
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'] as const;
/** Used when Google's answer says nothing (it sends a few hours). */
const DEFAULT_KEYS_TTL_MS = 60 * 60 * 1000;

let cachedKeys: { keys: Record<string, unknown>[]; expiresAt: number } | null = null;

async function googleSigningKeys(): Promise<Record<string, unknown>[]> {
  if (cachedKeys && cachedKeys.expiresAt > Date.now()) return cachedKeys.keys;
  const response = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Google signing keys: ${response.status}`);
  const body = (await response.json()) as { keys?: unknown };
  const keys = Array.isArray(body.keys) ? body.keys.filter((k): k is Record<string, unknown> => !!k && typeof k === 'object') : [];
  if (keys.length === 0) throw new Error('Google signing keys: none in the answer');
  const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '')?.[1];
  cachedKeys = { keys, expiresAt: Date.now() + (maxAge ? Number(maxAge) * 1000 : DEFAULT_KEYS_TTL_MS) };
  return keys;
}

/** The `extractorParams` a Google ID token's `verifiedIdToken` fact is checked with, for the client ids in `audience`. */
export async function googleIdTokenParams(audience: readonly string[] = [config.email.clientId]): Promise<ExtractorParams> {
  return { verifiedIdToken: { keys: await googleSigningKeys(), audience: audience.filter(Boolean), issuers: GOOGLE_ISSUERS } };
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
  if (response.status < 200 || response.status >= 300) {
    // The status only: Google's error text comes back encrypted with the rest of the answer.
    throw new Error(`Google token endpoint answered ${response.status} (${operation})`);
  }
  const { facts, sealed } = await gatewayAnswerUnreadable('googleOAuthToken', response, workspaceId, await googleIdTokenParams(audience));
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
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Google token endpoint answered ${response.status} (google.oauth.sign-in)`);
  }
  // factsOnly: no workspace key is used, so none is named.
  const facts = await gatewayAnswerFacts('googleSignInToken', response, '', await googleIdTokenParams(params.audience));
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
