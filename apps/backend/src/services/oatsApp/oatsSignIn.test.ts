import crypto from 'crypto';

const store = new Map<string, string>();
jest.mock('@/services/redisService', () => ({
  redisService: {
    set: async (key: string, value: string) => Boolean(store.set(key, value)),
    get: async (key: string) => store.get(key) ?? null,
    getClient: () => ({
      eval: async (_lua: string, _keys: number, key: string) => {
        const value = store.get(key) ?? null;
        store.delete(key);
        return value;
      },
    }),
  },
}));

import { decideSignIn, pendingSignIn, readSignInAsk, redeemCode, startSignIn, type SignInAsk } from './oatsSignIn';

const verifier = crypto.randomBytes(32).toString('base64url');
const redirectUri = 'http://127.0.0.1:49152/oauth/callback';
const query = {
  client_id: 'xyne-oats',
  redirect_uri: redirectUri,
  response_type: 'code',
  code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method: 'S256',
  state: 'state-1',
  device_name: 'My Mac\u0000',
};
const user = { userId: 'user-1', workspaceId: 'workspace-1' };
const ask = readSignInAsk(query) as SignInAsk;

/** Approves a new sign-in. Answers its code. */
async function approvedCode(): Promise<string> {
  const callback = await decideSignIn(await startSignIn(ask, null), user);
  return new URL(callback!).searchParams.get('code')!;
}

beforeEach(() => store.clear());

describe('a Xyne Oats sign-in request', () => {
  it('is read, with the device name cleaned', () => {
    expect(ask).toEqual({ redirectUri, codeChallenge: query.code_challenge, state: 'state-1', deviceName: 'My Mac' });
  });

  it.each([
    ['another client', { client_id: 'other' }],
    ['a callback on another host', { redirect_uri: 'http://evil.example/oauth/callback' }],
    ['a host that only starts like loopback', { redirect_uri: 'http://127.0.0.1.evil.example:80/oauth/callback' }],
    ['credentials in the callback', { redirect_uri: 'http://127.0.0.1:80@evil.example/oauth/callback' }],
    ['another path', { redirect_uri: 'http://127.0.0.1:49152/other' }],
    ['a query in the callback', { redirect_uri: `${redirectUri}?a=b` }],
    ['no challenge', { code_challenge: undefined }],
    ['a plain challenge', { code_challenge_method: 'plain' }],
    ['no state', { state: '' }],
    ['a list where a text belongs', { redirect_uri: [redirectUri] }],
  ])('is refused with %s', (_what, change) => {
    expect(readSignInAsk({ ...query, ...change })).toHaveProperty('problem');
  });
});

describe('a Xyne Oats sign-in', () => {
  it('gives the app that asked its user, once', async () => {
    const code = await approvedCode();
    const given = { code, verifier, redirectUri };
    expect(await redeemCode(given)).toEqual({ ...user, deviceName: 'My Mac' });
    expect(await redeemCode(given)).toBeNull();
  });

  it('sends the state back with the code', async () => {
    const callback = new URL((await decideSignIn(await startSignIn(ask, null), user))!);
    expect(callback.origin + callback.pathname).toBe(redirectUri);
    expect(callback.searchParams.get('state')).toBe('state-1');
  });

  it('is decided once', async () => {
    const id = await startSignIn(ask, '10.0.0.1');
    expect(await pendingSignIn(id)).toMatchObject({ ip: '10.0.0.1', deviceName: 'My Mac' });
    expect(await decideSignIn(id, user)).not.toBeNull();
    expect(await decideSignIn(id, user)).toBeNull();
    expect(await pendingSignIn(id)).toBeNull();
  });

  it('tells the app when it was denied', async () => {
    const callback = new URL((await decideSignIn(await startSignIn(ask, null), null))!);
    expect(callback.searchParams.get('error')).toBe('access_denied');
    expect(callback.searchParams.has('code')).toBe(false);
  });

  it('spends a code on a wrong verifier or callback', async () => {
    for (const wrong of [{ verifier: crypto.randomBytes(32).toString('base64url') }, { redirectUri: 'http://127.0.0.1:1/oauth/callback' }]) {
      const given = { code: await approvedCode(), verifier, redirectUri };
      expect(await redeemCode({ ...given, ...wrong })).toBeNull();
      expect(await redeemCode(given)).toBeNull();
    }
  });

  it('keeps no code in the clear', async () => {
    const code = await approvedCode();
    expect(JSON.stringify([...store])).not.toContain(code);
  });
});
