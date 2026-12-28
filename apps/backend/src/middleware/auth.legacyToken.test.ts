const SECRET = 'x'.repeat(32);

jest.mock('@/config/env', () => ({
  config: {
    env: 'test',
    session: { expiryDays: 30 },
    jwt: { secret: 'x'.repeat(32), expirationSeconds: 900 },
    internal: { tokenSigningKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60' },
  },
}));
jest.mock('@xyne/shared', () => ({
  OrgRole: { OWNER: 'owner', ADMIN: 'admin' },
  WorkspaceRole: { OWNER: 'owner', ADMIN: 'admin' },
  UserStatus: { INACTIVE: 'inactive' },
}));
jest.mock('@/utils/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { logger: { ...log, child: () => log }, loggerContext: { getStore: () => ({}), run: (_c: unknown, fn: () => void) => fn() } };
});
jest.mock('../services/authSessionService', () => ({
  authSessionService: { isSessionRevoked: async () => false },
  resolveDevicePlatform: () => 'web',
}));
jest.mock('@/claw/sessionToken', () => ({ CLAW_SESSION_HEADER: 'x-xyne-claw-session', clawSessionClaims: () => 'missing', mintClawSessionToken: () => undefined }));
jest.mock('@/bypassAcl/requestAuthServices', () => ({
  loadTokenUserAndOrgMemberData: async () => [
    { id: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', orgMemberId: 'm-1', role: 'member', status: 'active' },
    { role: 'member' },
  ],
}));
jest.mock('@/services/emailDomainPolicy', () => ({ isEmailDomainAllowed: () => true, EMAIL_DOMAIN_NOT_ALLOWED_ERROR: 'x', EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE: 'x' }));
jest.mock('./deviceCertificate', () => ({ deviceCertificateMismatch: () => null }));

import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { authMiddleware } from './auth';
import { jwtService } from '../services/jwtService';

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
