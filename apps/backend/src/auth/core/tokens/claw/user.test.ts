import jwt from 'jsonwebtoken';
import { config } from '@/config/env';
import { signEdJws, ed25519KeyFromSeed } from '@/auth/core/tokens/eddsa';
import { clawUserTokenClaims, mintClawUserToken } from '@/auth/core/tokens/claw/user';

const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER_SEED = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';

jest.mock('@/config/env', () => ({
  config: {
    internal: { userTokenSigningKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60' },
    clawUser: { jwtTtlSeconds: 900 },
  },
}));

const claims = { sub: 'user-1', workspaceId: 'ws-1', memberId: 'member-1' };
const now = () => Math.floor(Date.now() / 1000);
const sign = (body: object, options: { typ?: string; seed?: string } = {}) =>
  signEdJws(options.typ ?? 'xyne-claw-user', { aud: 'claw-user', iss: 'xyne', exp: now() + 60, ...body }, ed25519KeyFromSeed(options.seed ?? SEED));
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('clawUserTokenClaims', () => {
  it('accepts a token the backend minted (EdDSA, typ xyne-claw-user), until it expires', () => {
    const token = mintClawUserToken({ ...claims, appId: 'app-1' })!;
    expect(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString())).toEqual({ alg: 'EdDSA', typ: 'xyne-claw-user' });
    expect(clawUserTokenClaims(token)).toEqual({ ...claims, appId: 'app-1' });
    expect(clawUserTokenClaims(sign({ ...claims, exp: now() + 60 }))).toEqual(claims);
    expect(clawUserTokenClaims(sign({ ...claims, exp: now() - 1 }))).toBeUndefined();
  });

  it.each([
    ['another key', () => sign(claims, { seed: OTHER_SEED })],
    ['another type (an access token)', () => sign(claims, { typ: 'xyne-access' })],
    ['another audience', () => sign({ ...claims, aud: 'other' })],
    ['another issuer', () => sign({ ...claims, iss: 'other' })],
    ['no expiry', () => sign({ ...claims, exp: undefined })],
    ['HS256', () => jwt.sign(claims, 'some-secret', { algorithm: 'HS256', audience: 'claw-user', issuer: 'xyne', expiresIn: 60 })],
    ['alg none', () => `${b64({ alg: 'none', typ: 'xyne-claw-user' })}.${b64({ ...claims, aud: 'claw-user', iss: 'xyne' })}.`],
    ['missing claims', () => sign({ sub: 'user-1', workspaceId: 'ws-1' })],
  ])('refuses a token with %s', (_name, token) => {
    expect(clawUserTokenClaims(token())).toBeUndefined();
  });

  it('mints and accepts nothing when no key is set', () => {
    const token = mintClawUserToken(claims)!;
    const internal = config.internal as { userTokenSigningKey: string };
    internal.userTokenSigningKey = '';
    try {
      expect(mintClawUserToken(claims)).toBeUndefined();
      expect(clawUserTokenClaims(token)).toBeUndefined();
    } finally {
      internal.userTokenSigningKey = SEED;
    }
  });
});
