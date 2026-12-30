const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

jest.mock('@/config/env', () => ({
  config: {
    env: 'test',
    jwt: { secret: 'x'.repeat(32), expirationSeconds: 900 },
    internal: {
      scopeTokenSigningKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
      scopeTokenVerifyKey: '',
      userTokenSigningKey: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
      userTokenVerifyKey: '',
      scopeTokenEnforce: false,
    },
    otel: { serviceName: 'test' },
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { adoptScopeToken } from './adoptScopeToken';
import { config } from '@/config/env';
import { mintScopeToken, SCOPE_TOKEN_TYP } from '@/services/encryption/scopeToken';
import { ed25519KeyFromSeed, signEdJws } from '@/services/edJws';
import { jwtService } from '@/services/jwtService';
import { currentJobScopeToken } from '@/services/scopeContext';

afterEach(() => {
  config.internal.scopeTokenEnforce = false;
});

/** Runs the middleware with `token` in x-scope-token: the status it answered, whether it went on, and the token it adopted. */
function adopt(token?: string) {
  const req = { method: 'POST', baseUrl: '/internal', path: '/x', headers: token === undefined ? {} : { 'x-scope-token': token } } as unknown as Request;
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() } as unknown as Response;
  let seen: { token?: string } | undefined;
  adoptScopeToken(req, res, () => {
    seen = { token: currentJobScopeToken() };
  });
  const status = (res.status as jest.Mock).mock.calls[0]?.[0] as number | undefined;
  return { status, seen };
}

describe('adoptScopeToken', () => {
  it('adopts a scope token this backend signed', () => {
    const token = mintScopeToken({ wid: 'ws1', sub: 'job:x' });
    expect(adopt(token)).toEqual({ status: undefined, seen: { token } });
  });

  it('goes on with no scope at all when there is no header', () => {
    expect(adopt()).toEqual({ status: undefined, seen: { token: undefined } });
  });

  const now = () => Math.floor(Date.now() / 1000);
  const invalid: Array<[string, () => string]> = [
    ['a scope token another key signed', () => signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:x', iat: now(), exp: now() + 60 }, ed25519KeyFromSeed(OTHER))],
    ['an expired scope token', () => signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:x', iat: now() - 100, exp: now() - 1 }, ed25519KeyFromSeed(SEED))],
    ['a scope token with no expiry', () => signEdJws(SCOPE_TOKEN_TYP, { wid: 'ws1', sub: 'job:x' }, ed25519KeyFromSeed(SEED))],
    ['a token of another type', () => signEdJws('xyne-claw-user', { wid: 'ws1', sub: 'job:x', iat: now(), exp: now() + 60 }, ed25519KeyFromSeed(SEED))],
    ['an expired access token', () => signEdJws('xyne-access', { sub: 'u1', workspaceId: 'ws1', aud: 'xyne-user', iss: 'xyne', exp: now() - 1 }, ed25519KeyFromSeed(SEED))],
    ['an access token another key signed', () => signEdJws('xyne-access', { sub: 'u1', workspaceId: 'ws1', aud: 'xyne-user', iss: 'xyne', exp: now() + 60 }, ed25519KeyFromSeed(OTHER))],
    ['an HS256 access token', () => jwt.sign({ sub: 'u1', workspaceId: 'ws1' }, 'x'.repeat(32), { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', expiresIn: 60, header: { alg: 'HS256', typ: 'xyne-access' } })],
    ['a valid user access token', () => jwtService.generateToken({ sub: 'u1', email: 'a@b.c', name: 'A', workspaceId: 'ws1', memberId: 'm1' }, 600)],
    ['garbage', () => 'not.a.token'],
  ];

  it.each(invalid)('goes on without adopting %s', (_name, token) => {
    expect(adopt(token())).toEqual({ status: undefined, seen: { token: undefined } });
  });

  it.each(invalid)('with SCOPE_TOKEN_ENFORCE on, answers 401 to %s, and adopts nothing', (_name, token) => {
    config.internal.scopeTokenEnforce = true;
    expect(adopt(token())).toEqual({ status: 401, seen: undefined });
  });
});
