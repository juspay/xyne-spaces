/**
 * A sign-out the server has not confirmed is kept in secure storage and sent again until the
 * server ends the session: with the saved access token while it lasts, then by refreshing the
 * session with the saved refresh token. Secure storage, cookies and the network are faked.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockSecure = new Map<string, string>();
const mockCookies: Array<{ url: string; name: string; value: string; expires?: string }> = [];
const mockFetch = jest.fn<(url: string, options: unknown) => Promise<unknown>>();
const mockPost = jest.fn<(path: string, body: unknown, options: unknown) => Promise<unknown>>();

jest.mock('expo-secure-store', () => ({
  setItemAsync: async (key: string, value: string) => void mockSecure.set(key, value),
  getItemAsync: async (key: string) => mockSecure.get(key) ?? null,
  deleteItemAsync: async (key: string) => void mockSecure.delete(key),
}));
jest.mock('@react-native-cookies/cookies', () => ({
  __esModule: true,
  default: {
    set: async (url: string, cookie: { name: string; value: string; expires?: string }) =>
      void mockCookies.push({ url, ...cookie }),
    get: async () => ({}),
  },
}));
jest.mock('@/src/config', () => ({ API_ORIGIN: 'https://api.test' }));
jest.mock('@/src/utils/apiCookieHeader', () => ({
  REFRESH_SESSION_URL: 'https://api.test/api/auth/refresh-session',
  XYNE_LAST_WORKSPACE_COOKIE: 'xyne_last_workspace',
  workspaceTokenCookieName: (id: string) => `xyne_ws_${id}_token`,
  getCookieValueFromJar: async () => undefined,
}));
jest.mock('@/src/utils/mtlsHttpClient', () => ({
  mtlsFetch: (url: string, options: unknown) => mockFetch(url, options),
  getResponseJson: (response: { body: unknown }) => response.body,
}));
jest.mock('@/src/services/apiClient', () => ({
  apiPost: (path: string, body: unknown, options: unknown) => mockPost(path, body, options),
  isMtlsRequestError: (error: unknown) =>
    typeof error === 'object' && error !== null && 'statusCode' in error,
}));
jest.mock('@/src/services/protectedAuthTokenStore', () => ({
  AUTH_TOKEN_SECURE_STORE_OPTIONS: {},
}));
jest.mock('@/src/services/sessionTokenPolicy', () => ({
  isSessionEndedRefusal: (_status: number, body: { code?: string } | null) =>
    body?.code === 'SESSION_ENDED',
}));

import {
  accessTokenExpiresAt,
  cookieFromSetCookie,
  PENDING_SIGN_OUT_MAX_AGE_MS,
  readPendingSignOut,
  savePendingSignOut,
  sendPendingSignOut,
} from '@/src/services/pendingSignOut';

const NOW = 1_800_000_000_000;
const jwt = (expMs: number): string =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000) })).toString('base64url')}.s`;
const save = (over: Record<string, unknown> = {}) =>
  savePendingSignOut({
    userId: 'u1',
    workspaceId: 'w1',
    accessToken: jwt(NOW + 10 * 60_000),
    refreshToken: 'xs-old',
    savedAt: NOW - 60_000,
    ...over,
  });
const send = (current = true) =>
  sendPendingSignOut(
    () => current,
    () => NOW,
  );

beforeEach(() => {
  mockSecure.clear();
  mockCookies.length = 0;
  mockFetch.mockReset();
  mockPost.mockReset();
});

describe('saved sign-out', () => {
  it('does nothing when none is saved', async () => {
    await expect(send()).resolves.toBe('done');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('ends the session with the saved access token while it lasts, then forgets it', async () => {
    await save();
    mockPost.mockResolvedValue({ success: true });
    await expect(send()).resolves.toBe('done');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockPost).toHaveBeenCalledWith(
      '/v2/auth/logout',
      { userId: 'u1', signOut: true },
      { headers: { Accept: 'application/json', 'x-workspace-id': 'w1' } },
    );
    expect(await readPendingSignOut()).toBeNull();
    // The session's cookie is put in for the request and taken out again.
    const jwtCookies = mockCookies.filter(c => c.name === 'xyne_ws_w1_token');
    expect(jwtCookies[0]?.expires).toBeUndefined();
    expect(jwtCookies.at(-1)?.expires).toBeDefined();
  });

  it('keeps it for later when the server cannot be reached', async () => {
    await save();
    mockPost.mockRejectedValue(new Error('offline'));
    await expect(send()).resolves.toBe('retry_later');
    expect(await readPendingSignOut()).not.toBeNull();
  });

  it('refreshes an expired access token first, and saves the new refresh token', async () => {
    await save({ accessToken: jwt(NOW - 60_000) });
    mockFetch.mockResolvedValue({
      statusCode: 200,
      body: { success: true },
      headers: {
        'set-cookie': [
          `xyne_ws_w1_token=${jwt(NOW + 900_000)}; Path=/; HttpOnly`,
          'xs=xs-new; Path=/api/auth/refresh-session; HttpOnly',
        ],
      },
    });
    mockPost.mockRejectedValue(new Error('offline'));
    await expect(send()).resolves.toBe('retry_later');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockCookies.some(c => c.name === 'xs' && c.value === 'xs-old')).toBe(true);
    const kept = await readPendingSignOut();
    expect(kept?.refreshToken).toBe('xs-new');
    expect(accessTokenExpiresAt(kept?.accessToken ?? '')).toBe(NOW + 900_000);
  });

  it('forgets it when the server says the session has already ended', async () => {
    await save({ accessToken: jwt(NOW - 60_000) });
    mockFetch.mockResolvedValue({ statusCode: 401, body: { code: 'SESSION_ENDED' }, headers: {} });
    await expect(send()).resolves.toBe('done');
    expect(mockPost).not.toHaveBeenCalled();
    expect(await readPendingSignOut()).toBeNull();
  });

  it('keeps it on a refusal that is not the server ending the session', async () => {
    await save({ accessToken: jwt(NOW - 60_000) });
    mockFetch.mockResolvedValue({ statusCode: 403, body: null, headers: {} });
    await expect(send()).resolves.toBe('retry_later');
    expect(await readPendingSignOut()).not.toBeNull();
  });

  it('forgets it once the session would have ended by itself', async () => {
    await save({ savedAt: NOW - PENDING_SIGN_OUT_MAX_AGE_MS - 1 });
    await expect(send()).resolves.toBe('done');
    expect(mockPost).not.toHaveBeenCalled();
    expect(await readPendingSignOut()).toBeNull();
  });

  it('sends nothing and touches no cookie once someone is signing in', async () => {
    await save();
    await expect(send(false)).resolves.toBe('retry_later');
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockCookies).toHaveLength(0);
  });
});

describe('cookieFromSetCookie', () => {
  it('reads a cookie from separate or folded Set-Cookie lines', () => {
    expect(cookieFromSetCookie({ 'Set-Cookie': 'a=1; Path=/, xs=two; Path=/x' }, 'xs')).toBe('two');
    expect(cookieFromSetCookie({ 'set-cookie': ['xs=; Path=/'] }, 'xs')).toBeUndefined();
  });
});
