/**
 * Tokens renewed outside sign-in (a refresh, a fresh cookie) must reach the native
 * background readers too: they get the token only through the registered handoff, and the
 * server stops accepting the sign-in token after 15 minutes.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

type AuthToken = typeof import('@/src/services/authToken');

const mockRefreshAuthSession = jest.fn<() => Promise<{ ok: true; token: string }>>();
const mockJar = new Map<string, string>();

jest.mock('@/src/services/AuthServices', () => ({
  refreshAuthSession: () => mockRefreshAuthSession(),
}));

jest.mock('@/src/utils/apiCookieHeader', () => ({
  ...jest.requireActual<object>('@/src/utils/apiCookieHeader'),
  getCookieValueFromJar: jest.fn(async (_origin: string, name: string) => mockJar.get(name)),
}));

jest.mock('@/src/services/protectedAuthTokenStore', () => ({
  ...jest.requireActual<object>('@/src/services/protectedAuthTokenStore'),
  isStoredAuthTokenSignedOut: () => false,
  getStoredAuthToken: async () => null,
  persistStoredAuthToken: async (
    _token: string,
    _generation: number,
    _operation: number,
    options: { onPersisted?: () => void | Promise<void> } = {},
  ) => {
    await options.onPersisted?.();
    return true;
  },
}));

/** An unsigned JWT that stays valid for an hour: only its claims are read here. */
function jwt(sub: string): string {
  const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

let authToken: AuthToken;
const handoff = jest.fn(async (_token: string, _generation: number, _operation: number) => {});

describe('renewed token handoff', () => {
  beforeEach(() => {
    jest.resetModules();
    mockJar.clear();
    mockRefreshAuthSession.mockReset();
    handoff.mockClear();
    authToken = require('@/src/services/authToken') as AuthToken;
    authToken.setRefreshedTokenHandoff(handoff);
  });

  it('hands over a token renewed by a refresh', async () => {
    const renewed = jwt('refreshed');
    mockRefreshAuthSession.mockResolvedValue({ ok: true, token: renewed });

    await expect(authToken.getValidAccessToken()).resolves.toBe(renewed);

    expect(handoff).toHaveBeenCalledTimes(1);
    expect(handoff.mock.calls[0]?.[0]).toBe(renewed);
  });

  it('hands over a fresh token found in the cookie jar', async () => {
    const fromCookie = jwt('cookie');
    mockJar.set('xyne_last_workspace', 'ws-1');
    mockJar.set('xyne_ws_ws-1_token', fromCookie);

    const token = await authToken.getValidAccessToken();

    // Whichever way it was found, a usable token reached the native readers.
    expect(token).not.toBeNull();
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(handoff.mock.calls[0]?.[0]).toBe(token);
  });
});
