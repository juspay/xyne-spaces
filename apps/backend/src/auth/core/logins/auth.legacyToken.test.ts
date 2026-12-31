const SECRET = 'x'.repeat(32);

jest.mock('@/config/env', () => ({
  config: {
    env: 'test',
    session: { expiryDays: 30 },
    jwt: { secret: 'x'.repeat(32), expirationSeconds: 900 },
    internal: { userTokenSigningKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60' },
  },
}));
jest.mock('@xyne/shared', () => ({
  OrgRole: { OWNER: 'owner', ADMIN: 'admin' },
  WorkspaceRole: { OWNER: 'owner', ADMIN: 'admin' },
  UserStatus: { ACTIVE: 'active', INACTIVE: 'inactive' },
}));
jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { logger: { ...log, child: () => log }, loggerContext: { getStore: () => ({}), run: (_c: unknown, fn: () => void) => fn() } };
});
jest.mock('@/auth/core/sessions/authSessionService', () => ({
  authSessionService: { isSessionRevoked: async () => false },
  resolveDevicePlatform: () => 'web',
}));
jest.mock('@/auth/core/tokens/clawSessionToken', () => ({ CLAW_SESSION_HEADER: 'x-xyne-claw-session', clawSessionClaims: () => 'missing', mintClawSessionToken: () => undefined }));
jest.mock('@/bypassAcl/requestAuthServices', () => ({
  loadTokenUserAndOrgMemberData: async () => [
    { id: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', orgMemberId: 'm-1', role: 'member', status: 'active' },
    { role: 'member' },
  ],
}));
jest.mock('@/services/emailDomainPolicy', () => ({ isEmailDomainAllowed: () => true, EMAIL_DOMAIN_NOT_ALLOWED_ERROR: 'x', EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE: 'x' }));
jest.mock('@/middleware/deviceCertificate', () => ({ deviceCertificateMismatch: () => null }));

import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { authMiddleware } from './auth';
import { jwtService, LEGACY_HS256_ISSUED_BEFORE } from '@/auth/core/tokens/jwtService';

const claims = { sub: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', memberId: 'm-1', sid: 's-1', wsa: 'wa-1' };

function run(token: string, bearer = false) {
  const cookies: Array<{ name: string; value: string; options: { path?: string; maxAge?: number } }> = [];
  const req = {
    method: 'GET',
    path: '/x',
    originalUrl: '/api/x',
    headers: bearer ? { authorization: `Bearer ${token}` } : { 'x-workspace-id': 'ws-1' },
    cookies: bearer ? {} : { 'xyne_ws_ws-1_token': token, u_cohort: 'skip' },
  } as unknown as Request;
  const res = {
    cookie: (name: string, value: string, options: { path?: string; maxAge?: number }) => cookies.push({ name, value, options }),
    setHeader: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as unknown as Response;
  return new Promise<{ req: Request; cookies: typeof cookies }>((resolve, reject) => {
    const next: NextFunction = (err?: unknown) => (err ? reject(err) : resolve({ req, cookies }));
    void (bearer ? authMiddleware.authenticateWithBearer : authMiddleware.authenticate)(req, res, next).then(() => {
      if ((res.status as jest.Mock).mock.calls.length) reject(new Error(`refused ${JSON.stringify((res.json as jest.Mock).mock.calls)}`));
    });
  });
}

const headerOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());

describe('access tokens across the switch to EdDSA', () => {
  it('admits an EdDSA token as it is, and sets no cookie', async () => {
    const token = jwtService.generateToken(claims, 600);
    const { req, cookies } = await run(token);
    expect(req.authToken).toBe(token);
    expect(cookies.filter((c) => c.name.startsWith('xyne_ws_'))).toEqual([]);
  });

  it('admits an HS256 token from before the switch, going on with one signed with the key for the same claims and lifetime', async () => {
    const legacy = jwt.sign(claims, SECRET, { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', expiresIn: 300 });
    const { req, cookies } = await run(legacy);
    expect(req.authToken).not.toBe(legacy);
    expect(headerOf(req.authToken!)).toEqual({ alg: 'EdDSA', typ: 'xyne-access' });
    const reissued = jwtService.verifyToken(req.authToken!);
    expect(reissued).toMatchObject(claims);
    expect(Math.abs(reissued.exp! - jwtService.decodeToken(legacy)!.exp!)).toBeLessThanOrEqual(1);
    // the new token replaces the cookie; the last-workspace pointer is left alone
    const set = cookies.filter((c) => c.name === 'xyne_ws_ws-1_token');
    expect(set.length).toBeGreaterThan(0);
    expect(set.every((c) => c.value === req.authToken && (c.options.maxAge ?? 0) > 0 && (c.options.maxAge ?? 0) <= 300_000)).toBe(true);
    expect(cookies.some((c) => c.name === 'xyne_last_workspace')).toBe(false);
  });

  it('reissues a legacy Bearer for the request only: no cookie', async () => {
    const legacy = jwt.sign(claims, SECRET, { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', expiresIn: 300 });
    const { req, cookies } = await run(legacy, true);
    expect(headerOf(req.authToken!).alg).toBe('EdDSA');
    expect(cookies.filter((c) => c.name.startsWith('xyne_ws_'))).toEqual([]);
  });

  it('refuses an HS256 token signed with another secret', async () => {
    const forged = jwt.sign(claims, 'y'.repeat(32), { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', expiresIn: 300 });
    await expect(run(forged)).rejects.toThrow(/TOKEN_INVALID/);
  });
});

describe('the limits on HS256 tokens', () => {
  const now = () => Math.floor(Date.now() / 1000);
  const legacy = (payload: object, options: jwt.SignOptions = {}) =>
    jwt.sign({ ...claims, ...payload }, SECRET, { algorithm: 'HS256', audience: 'xyne-user', issuer: 'xyne', ...options });

  it('caps the reissued token at JWT_EXPIRATION_SECONDS from now, and its cookie with it', async () => {
    // Within the lifetime from its iat, but further than the lifetime from now.
    const iat = now() + 120;
    const { req, cookies } = await run(legacy({ iat, exp: iat + 900 }));
    const reissued = jwtService.verifyToken(req.authToken!);
    expect(reissued.exp! - now()).toBeLessThanOrEqual(900);
    expect(reissued.exp!).toBeLessThan(iat + 900);
    const set = cookies.filter((c) => c.name === 'xyne_ws_ws-1_token');
    expect(set.length).toBeGreaterThan(0);
    expect(set.every((c) => (c.options.maxAge ?? 0) <= 900_000)).toBe(true);
  });

  it('refuses one that lives longer than an access token is issued for', async () => {
    await expect(run(legacy({}, { expiresIn: 3600 }))).rejects.toThrow(/TOKEN_INVALID/);
    expect(() => jwtService.verifyToken(legacy({}, { expiresIn: 901 }))).toThrow('Invalid JWT token');
  });

  it('refuses a token with a minute or less left as expired, so the client refreshes before the request starts', async () => {
    await expect(run(legacy({ iat: now() - 840, exp: now() + 30 }))).rejects.toThrow(/TOKEN_EXPIRED/);
    // with more than a minute left it is admitted
    await expect(run(legacy({ iat: now() - 600, exp: now() + 300 }))).resolves.toBeDefined();
    // one issued for less than two minutes (a session about to end) is used to its end
    const short = jwtService.generateToken(claims, 90);
    expect((await run(short)).req.authToken).toBe(short);
  });

  it('refuses one with no iat, or no exp', async () => {
    await expect(run(legacy({}, { expiresIn: 300, noTimestamp: true }))).rejects.toThrow(/TOKEN_INVALID/);
    await expect(run(legacy({}))).rejects.toThrow(/TOKEN_INVALID/);
  });

  it('refuses one issued at or after LEGACY_HS256_ISSUED_BEFORE, and takes one issued just before', async () => {
    const cutoff = Math.floor(LEGACY_HS256_ISSUED_BEFORE.getTime() / 1000);
    // Just before the cutoff, so that none of these has expired.
    jest.useFakeTimers({ now: (cutoff - 30) * 1000 });
    try {
      expect(() => jwtService.verifyToken(legacy({ iat: cutoff, exp: cutoff + 300 }))).toThrow('Invalid JWT token');
      expect(() => jwtService.verifyToken(legacy({ iat: cutoff + 60, exp: cutoff + 360 }))).toThrow('Invalid JWT token');
      expect(jwtService.verifyToken(legacy({ iat: cutoff - 1, exp: cutoff + 299 }))).toMatchObject(claims);
    } finally {
      jest.useRealTimers();
    }
  });
});
