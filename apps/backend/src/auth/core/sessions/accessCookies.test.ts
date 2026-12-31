jest.mock('@/config/env', () => ({
  config: {
    env: 'test',
    session: { expiryDays: 30 },
    jwt: { secret: 'x'.repeat(32), expirationSeconds: 900 },
    internal: { userTokenSigningKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60' },
  },
}));
// Both pull in @xyne/shared's sync client, which jest cannot parse.
jest.mock('@/auth/core/sessions/authSession', () => ({
  resolveDevicePlatform: (req: { headers: Record<string, string> }) => (req.headers['x-platform'] === 'mobile' ? 'ios' : 'web'),
}));
jest.mock('@/auth/core/tokens/claw/session', () => ({ CLAW_SESSION_HEADER: 'x-xyne-claw-session', mintClawSessionToken: () => undefined }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

import jwt from 'jsonwebtoken';
import { clearAccessCookies, mintAccessToken, setAccessCookies } from '@/auth/core/sessions/accessCookies';
import { jwtService } from '@/auth/core/tokens/accessToken';
import { ed25519KeyFromSeed, signEdJws, verifyEdJws } from '@/auth/core/tokens/eddsa';

const SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const partsOf = (token: string) => token.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));

const user = { id: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', orgMemberId: 'm-1' };

describe('mintAccessToken', () => {
  it('carries the auth session as sid and the workspace access row as wsa', () => {
    const { token } = mintAccessToken({
      user,
      sessionId: 's-1',
      workspaceAccessId: 'wa-1',
      refreshTokenExpiry: new Date(Date.now() + 3_600_000),
    });
    expect(jwtService.verifyToken(token)).toMatchObject({ sub: 'u-1', workspaceId: 'ws-1', memberId: 'm-1', sid: 's-1', wsa: 'wa-1' });
  });

  it('omits wsa when there is no session', () => {
    const token = jwtService.generateToken({ sub: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', memberId: 'm-1' });
    const payload = jwtService.verifyToken(token);
    expect(payload.sid).toBeUndefined();
    expect(payload.wsa).toBeUndefined();
  });
});

describe('access tokens signed with the access-token key', () => {
  const claims = { sub: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', memberId: 'm-1', sid: 's-1', wsa: 'wa-1' };
  const now = () => Math.floor(Date.now() / 1000);

  it('are EdDSA, typ xyne-access, and verify with the public half of the key', () => {
    const token = jwtService.generateToken(claims, 600);
    const [header, payload] = partsOf(token);
    expect(header).toEqual({ alg: 'EdDSA', typ: 'xyne-access' });
    expect(payload).toMatchObject({ ...claims, aud: 'xyne-user', iss: 'xyne' });
    expect(payload.exp - payload.iat).toBe(600);
    expect(verifyEdJws(token, 'xyne-access', ed25519KeyFromSeed(SEED))).toMatchObject(claims);
    expect(jwtService.isLegacyAccessToken(token)).toBe(false);
    expect(jwtService.verifyToken(token)).toMatchObject(claims);
  });

  it.each([
    ['another key', () => signEdJws('xyne-access', { ...claims, aud: 'xyne-user', iss: 'xyne', exp: now() + 60 }, ed25519KeyFromSeed('4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb'))],
    ['another type', () => signEdJws('xyne-claw-user', { ...claims, aud: 'xyne-user', iss: 'xyne', exp: now() + 60 }, ed25519KeyFromSeed(SEED))],
    ['another audience', () => signEdJws('xyne-access', { ...claims, aud: 'claw-user', iss: 'xyne', exp: now() + 60 }, ed25519KeyFromSeed(SEED))],
    ['an HS256 token signed with another secret', () => jwt.sign(claims, 'y'.repeat(32), { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', expiresIn: 60 })],
  ])('refuses %s', (_name, token) => {
    expect(() => jwtService.verifyToken(token())).toThrow('Invalid JWT token');
  });

  it('refuses an expired token as expired', () => {
    const token = signEdJws('xyne-access', { ...claims, aud: 'xyne-user', iss: 'xyne', exp: now() - 1 }, ed25519KeyFromSeed(SEED));
    expect(() => jwtService.verifyToken(token)).toThrow('JWT token has expired');
  });

  it('still takes an HS256 token from before the switch, and reissues it signed with the key, expiring when it does', () => {
    const legacy = jwt.sign(claims, 'x'.repeat(32), { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', expiresIn: 300 });
    expect(jwtService.isLegacyAccessToken(legacy)).toBe(true);
    const payload = jwtService.verifyToken(legacy);
    const reissued = jwtService.reissueLegacyToken(payload);
    const [header, body] = partsOf(reissued);
    expect(header.alg).toBe('EdDSA');
    expect(body).toMatchObject({ ...claims, aud: 'xyne-user', iss: 'xyne' });
    expect(Math.abs(body.exp - payload.exp!)).toBeLessThanOrEqual(1);
    expect(jwtService.verifyToken(reissued)).toMatchObject(claims);
  });
});

describe('the paths a session is sent on', () => {
  const minted = { token: 'spaces-jwt', clawToken: 'claw-jwt', lifetimeSeconds: 900, expiresAt: 0 };
  const cookies = (headers: Record<string, string>, act: (req: never, res: never) => void) => {
    const seen: string[] = [];
    const record = (name: string, options: { path?: string }) => seen.push(`${name} ${options.path}`);
    const res = {
      cookie: (name: string, _value: string, options: { path?: string }) => record(name, options),
      clearCookie: record,
    };
    act({ headers, cookies: { 'xyne_ws_ws-1_token': 'spaces-jwt' } } as never, res as never);
    return seen.sort();
  };
  const browser = ['xyne_claw_ws-1_token /claw/api', 'xyne_last_workspace /', 'xyne_ws_ws-1_token /api', 'xyne_ws_ws-1_token /zero'];

  it("keeps a browser's session JWT off claw-auth's path, which gets the Claw token", () => {
    expect(cookies({}, (req, res) => setAccessCookies(req, res, 'ws-1', minted))).toEqual(browser);
  });

  it('gives a native client one JWT cookie on "/", as it reads its jar by origin', () => {
    expect(cookies({ 'x-platform': 'mobile' }, (req, res) => setAccessCookies(req, res, 'ws-1', minted))).toEqual([
      'xyne_claw_ws-1_token /claw/api', 'xyne_last_workspace /', 'xyne_ws_ws-1_token /',
    ]);
  });

  it('gives the dashboard inside the mobile app the same single "/" cookie, set and cleared', () => {
    const webView = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 lotusWebEngine' };
    const native = ['xyne_claw_ws-1_token /claw/api', 'xyne_last_workspace /', 'xyne_ws_ws-1_token /'];
    expect(cookies(webView, (req, res) => setAccessCookies(req, res, 'ws-1', minted))).toEqual(native);
    expect(cookies(webView, (req, res) => clearAccessCookies(req, res))).toEqual(native);
  });

  it('clears each cookie on the path it was set for', () => {
    expect(cookies({}, (req, res) => clearAccessCookies(req, res))).toEqual(browser);
  });
});
