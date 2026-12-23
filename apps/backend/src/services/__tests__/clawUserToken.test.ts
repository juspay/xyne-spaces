import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { clawUserTokenClaims, mintClawUserToken } from '../clawUserToken';

jest.mock('@/config/env', () => ({
  config: { clawUser: { jwtSecret: 'claw-user-test-secret', jwtTtlSeconds: 900 } },
}));

const claims = { sub: 'user-1', workspaceId: 'ws-1', memberId: 'member-1' };
const sign = (body: object, secret: string, options: jwt.SignOptions = {}) =>
  jwt.sign(body, secret, { algorithm: 'HS256', audience: 'claw-user', issuer: 'xyne', ...options });
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('clawUserTokenClaims', () => {
  it('accepts a token the backend minted, until it expires', () => {
    expect(clawUserTokenClaims(mintClawUserToken({ ...claims, appId: 'app-1' })!)).toEqual({
      ...claims,
      appId: 'app-1',
    });
    const expiringIn = (seconds: number) =>
      sign({ ...claims, exp: Math.floor(Date.now() / 1000) + seconds }, config.clawUser.jwtSecret);
    expect(clawUserTokenClaims(expiringIn(60))).toEqual(claims);
    expect(clawUserTokenClaims(expiringIn(-1))).toBeUndefined();
  });

  it.each([
    ['another secret', () => sign(claims, 'another-secret')],
    ['another audience', () => sign(claims, config.clawUser.jwtSecret, { audience: 'other' })],
    ['another issuer', () => sign(claims, config.clawUser.jwtSecret, { issuer: 'other' })],
    ['another algorithm', () => sign(claims, config.clawUser.jwtSecret, { algorithm: 'HS512' })],
    [
      'alg none',
      () =>
        `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...claims, aud: 'claw-user', iss: 'xyne' })}.`,
    ],
    [
      'missing claims',
      () => sign({ sub: 'user-1', workspaceId: 'ws-1' }, config.clawUser.jwtSecret),
    ],
  ])('refuses a token with %s', (_name, token) => {
    expect(clawUserTokenClaims(token())).toBeUndefined();
  });

  it('refuses every token when no secret is set', () => {
    const token = mintClawUserToken(claims)!;
    const clawUser = config.clawUser as { jwtSecret: string };
    clawUser.jwtSecret = '';
    try {
      expect(clawUserTokenClaims(token)).toBeUndefined();
    } finally {
      clawUser.jwtSecret = 'claw-user-test-secret';
    }
  });
});
