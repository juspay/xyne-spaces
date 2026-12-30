import CookieManager from '@react-native-cookies/cookies';
import * as SecureStore from 'expo-secure-store';

import { API_ORIGIN } from '../config';
import {
  getCookieValueFromJar,
  REFRESH_SESSION_URL,
  workspaceTokenCookieName,
  XYNE_LAST_WORKSPACE_COOKIE,
} from '../utils/apiCookieHeader';
import { getResponseJson, mtlsFetch } from '../utils/mtlsHttpClient';
import { apiPost, isMtlsRequestError } from './apiClient';
import { AUTH_TOKEN_SECURE_STORE_OPTIONS } from './protectedAuthTokenStore';
import { classifyRemoteLogoutResponse } from './remoteLogoutOutcome';
import { isSessionEndedRefusal } from './sessionTokenPolicy';

/**
 * A sign-out the server has not confirmed. Kept in the phone's secure storage, like the sign-in
 * token, so it survives the app closing, and sent again until the server ends that session.
 *
 * The access token lasts 15 minutes and the session 180 days, so the refresh token is kept too:
 * once the access token has expired, it is the only way to reach that session and end it.
 */
export type PendingSignOut = {
  userId: string;
  workspaceId: string;
  accessToken: string;
  refreshToken?: string;
  savedAt: number;
};

const STORE_KEY = 'lotus_pending_sign_out';
const REFRESH_COOKIE = 'xs';
/** The server's session lifetime. After it the session has ended by itself. */
export const PENDING_SIGN_OUT_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
/** An access token this close to expiring is refreshed first. */
const ACCESS_TOKEN_MARGIN_MS = 60_000;

export type PendingSignOutResult = 'done' | 'retry_later';

export async function readSessionRefreshToken(): Promise<string | undefined> {
  return getCookieValueFromJar(REFRESH_SESSION_URL, REFRESH_COOKIE);
}

export async function savePendingSignOut(pending: PendingSignOut): Promise<void> {
  await SecureStore.setItemAsync(
    STORE_KEY,
    JSON.stringify(pending),
    AUTH_TOKEN_SECURE_STORE_OPTIONS,
  );
}

export async function clearPendingSignOut(): Promise<void> {
  await SecureStore.deleteItemAsync(STORE_KEY, AUTH_TOKEN_SECURE_STORE_OPTIONS).catch(
    () => undefined,
  );
}

export function parsePendingSignOut(raw: string | null): PendingSignOut | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingSignOut>;
    if (
      typeof value.userId !== 'string' ||
      !value.userId ||
      typeof value.workspaceId !== 'string' ||
      !value.workspaceId ||
      typeof value.accessToken !== 'string' ||
      !value.accessToken ||
      typeof value.savedAt !== 'number'
    ) {
      return null;
    }
    return {
      userId: value.userId,
      workspaceId: value.workspaceId,
      accessToken: value.accessToken,
      ...(typeof value.refreshToken === 'string' && value.refreshToken
        ? { refreshToken: value.refreshToken }
        : {}),
      savedAt: value.savedAt,
    };
  } catch {
    return null;
  }
}

export async function readPendingSignOut(): Promise<PendingSignOut | null> {
  try {
    return parsePendingSignOut(
      await SecureStore.getItemAsync(STORE_KEY, AUTH_TOKEN_SECURE_STORE_OPTIONS),
    );
  } catch {
    return null;
  }
}

/** When a JWT expires, in ms, or null if it can't be read. */
export function accessTokenExpiresAt(token: string): number | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(globalThis.atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as {
      exp?: unknown;
    };
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** The value a `Set-Cookie` header gives `name`, if any. */
export function cookieFromSetCookie(
  headers: Record<string, string | string[]>,
  name: string,
): string | undefined {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'set-cookie') continue;
    for (const entry of Array.isArray(value) ? value : [value]) {
      // Some bridges fold several cookies into one line, split on the comma before a new name.
      lines.push(...entry.split(/,(?=\s*[^;,\s]+=)/));
    }
  }
  for (const line of lines) {
    const [pair] = line.trim().split(';');
    const at = pair?.indexOf('=') ?? -1;
    if (pair && at > 0 && pair.slice(0, at).trim() === name) {
      const value = pair.slice(at + 1).trim();
      return value || undefined;
    }
  }
  return undefined;
}

const pathOf = (url: string): string => new URL(url).pathname;

async function setCookie(url: string, name: string, value: string, path: string): Promise<void> {
  await CookieManager.set(url, { name, value, path });
}

async function expireCookie(url: string, name: string, path: string): Promise<void> {
  const expires = new Date(1000).toISOString();
  await CookieManager.set(url, { name, value: '', path, expires }).catch(() => undefined);
}

type Refreshed =
  | { kind: 'ok'; accessToken: string; refreshToken?: string }
  | { kind: 'ended' }
  | { kind: 'failed' };

/** Swaps the saved refresh token for a fresh access token to that same session. */
async function refreshPendingSession(pending: PendingSignOut): Promise<Refreshed> {
  if (!pending.refreshToken) return { kind: 'ended' };
  await setCookie(
    REFRESH_SESSION_URL,
    REFRESH_COOKIE,
    pending.refreshToken,
    pathOf(REFRESH_SESSION_URL),
  );
  // The server refreshes the workspace this cookie names.
  await setCookie(API_ORIGIN, XYNE_LAST_WORKSPACE_COOKIE, pending.workspaceId, '/');
  const response = await mtlsFetch(REFRESH_SESSION_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    skipSessionRefresh: true,
  });
  if (response.statusCode === 401 || response.statusCode === 403) {
    let body: unknown = null;
    try {
      body = getResponseJson<unknown>(response);
    } catch {
      body = null;
    }
    return isSessionEndedRefusal(response.statusCode, body)
      ? { kind: 'ended' }
      : { kind: 'failed' };
  }
  if (response.statusCode < 200 || response.statusCode >= 300) return { kind: 'failed' };
  const accessToken =
    cookieFromSetCookie(response.headers, workspaceTokenCookieName(pending.workspaceId)) ??
    (await getCookieValueFromJar(API_ORIGIN, workspaceTokenCookieName(pending.workspaceId)));
  if (!accessToken) return { kind: 'failed' };
  // A refresh replaces the refresh token, so the old one no longer names the session.
  const refreshToken =
    cookieFromSetCookie(response.headers, REFRESH_COOKIE) ?? (await readSessionRefreshToken());
  return { kind: 'ok', accessToken, ...(refreshToken ? { refreshToken } : {}) };
}

/**
 * Sends a saved sign-out once. Done when the server has ended the session, or when it has ended
 * by itself; otherwise it stays saved for the next try.
 *
 * Only while nobody is signed in: it puts that session's cookies in the shared cookie store, and
 * clears them again after. `isCurrent` turns false as soon as a sign-in starts.
 */
export async function sendPendingSignOut(
  isCurrent: () => boolean,
  now: () => number = Date.now,
): Promise<PendingSignOutResult> {
  const pending = await readPendingSignOut();
  if (!pending) return 'done';
  if (now() - pending.savedAt > PENDING_SIGN_OUT_MAX_AGE_MS) {
    await clearPendingSignOut();
    return 'done';
  }
  if (!isCurrent()) return 'retry_later';

  const jwtCookie = workspaceTokenCookieName(pending.workspaceId);
  try {
    let accessToken = pending.accessToken;
    const expiresAt = accessTokenExpiresAt(accessToken);
    if (expiresAt === null || expiresAt - now() < ACCESS_TOKEN_MARGIN_MS) {
      const refreshed = await refreshPendingSession(pending);
      if (refreshed.kind === 'ended') {
        await clearPendingSignOut();
        return 'done';
      }
      if (refreshed.kind === 'failed' || !isCurrent()) return 'retry_later';
      accessToken = refreshed.accessToken;
      const { refreshToken: _old, ...rest } = pending;
      await savePendingSignOut({
        ...rest,
        accessToken,
        ...(refreshed.refreshToken ? { refreshToken: refreshed.refreshToken } : {}),
      });
    }

    // The server reads the session from this cookie, which sign-out deleted.
    await setCookie(API_ORIGIN, jwtCookie, accessToken, '/');
    if (!isCurrent()) return 'retry_later';
    try {
      const response = await apiPost<{ success: boolean }>(
        '/v2/auth/logout',
        { userId: pending.userId, signOut: true },
        { headers: { Accept: 'application/json', 'x-workspace-id': pending.workspaceId } },
      );
      if (!classifyRemoteLogoutResponse(response).confirmed) return 'retry_later';
    } catch (error) {
      // A valid token refused as signed out: the session has already ended.
      if (!(isMtlsRequestError(error) && error.statusCode === 401)) return 'retry_later';
    }
    await clearPendingSignOut();
    return 'done';
  } catch {
    return 'retry_later';
  } finally {
    // Only while still signed out: by now the cookies can belong to someone signing in.
    if (isCurrent()) {
      await expireCookie(API_ORIGIN, jwtCookie, '/');
      await expireCookie(REFRESH_SESSION_URL, REFRESH_COOKIE, pathOf(REFRESH_SESSION_URL));
      await expireCookie(API_ORIGIN, XYNE_LAST_WORKSPACE_COOKIE, '/');
    }
  }
}

const FIRST_RETRY_MS = 30_000;
const MAX_RETRY_MS = 5 * 60_000;

/**
 * Keeps sending a saved sign-out while the app is open and nobody signs in: now, then after 30
 * seconds, doubling up to every 5 minutes. Returns a function that stops it.
 */
export function finishPendingSignOut(isCurrent: () => boolean): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async (delay: number): Promise<void> => {
    if (stopped || !isCurrent()) return;
    const result = await sendPendingSignOut(() => !stopped && isCurrent());
    if (result === 'done' || stopped || !isCurrent()) return;
    timer = setTimeout(() => void run(Math.min(delay * 2, MAX_RETRY_MS)), delay);
  };
  void run(FIRST_RETRY_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
