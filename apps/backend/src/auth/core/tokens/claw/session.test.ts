import { generateKeyPairSync } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const mockConfig = {
  env: 'test',
  session: { expiryDays: 30 },
  jwt: { expirationSeconds: 900, forceLogoutBefore: undefined as number | undefined },
  xyneClaw: { delegationPrivateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), delegationKeyId: 'k1' },
};
const mockIsSessionRevoked = jest.fn();
const mockLoadUser = jest.fn();
jest.mock('@/config/env', () => ({ config: mockConfig }));
jest.mock('@/utils/logger', () => {
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: () => logger };
  return { logger, loggerContext: { getStore: () => ({}), run: (_context: unknown, fn: () => void) => fn() } };
});
jest.mock('@/auth/core/tokens/accessToken', () => ({ jwtService: { generateToken: () => 'request-token' } }));
jest.mock('@/auth/core/sessions/accessCookies', () => ({ workspaceTokenCookieName: (id: string) => `xyne_ws_${id}_token`, LAST_WORKSPACE_COOKIE: 'xyne_last_workspace' }));
jest.mock('@/auth/core/sessions/authSession', () => ({ authSessionService: { isSessionRevoked: mockIsSessionRevoked } }));
jest.mock('@/bypassAcl/requestAuthServices', () => ({ loadTokenUserAndOrgMemberData: mockLoadUser }));
jest.mock('@/services/emailDomainPolicy', () => ({ isEmailDomainAllowed: () => true }));
jest.mock('@xyne/shared', () => ({ OrgRole: {}, UserStatus: { INACTIVE: 'INACTIVE' }, WorkspaceRole: {} }));

import { authMiddleware } from '@/auth/core/logins/session';
import { CLAW_AUTH_AUDIENCE, SPACES_ISSUER, signSpacesJwt } from '@/auth/core/s2s/serviceKeys';
import { CLAW_SESSION_HEADER, CLAW_SESSION_TYP, clawSessionClaims, mintClawSessionToken } from '@/auth/core/tokens/claw/session';

const claims = { sub: 'u-1', workspaceId: 'ws-1', memberId: 'm-1', sid: 's-1', wsa: 'wa-1' };
const now = () => Math.floor(Date.now() / 1000);
const signed = (change: Record<string, unknown> = {}, typ = CLAW_SESSION_TYP) =>
  signSpacesJwt({ iss: SPACES_ISSUER, aud: CLAW_AUTH_AUDIENCE, sub: 'u-1', ws: 'ws-1', om: 'm-1', sid: 's-1', wsa: 'wa-1', iat: now(), exp: now() + 900, ...change }, typ);

beforeEach(() => {
  mockConfig.jwt.forceLogoutBefore = undefined;
  mockIsSessionRevoked.mockReset().mockResolvedValue(false);
  mockLoadUser.mockReset().mockResolvedValue([{ id: 'u-1', email: 'a@b.c', name: 'A', workspaceId: 'ws-1', orgMemberId: 'm-1' }, { role: 'member' }]);
});

describe('clawSessionClaims', () => {
  it('reads the claims of a token Spaces minted', () => {
    expect(clawSessionClaims(mintClawSessionToken(claims, 900))).toEqual(claims);
  });

  it.each([
    ['another kind of token', () => signed({}, 'claw-event+jwt')],
    ['another audience', () => signed({ aud: 'xyne-spaces-api' })],
    ['a missing session', () => signed({ sid: undefined })],
    ['a longer life than a session JWT', () => signed({ exp: now() + 901 })],
    ['a changed payload', () => signed()?.replace(/\.[^.]+\./, `.${Buffer.from('{"sub":"u-2"}').toString('base64url')}.`)],
    ['no token', () => undefined],
  ])('refuses %s', (_name, token) => {
    expect(clawSessionClaims(token())).toBe('invalid');
  });

  it('refuses a token at its exp, with no leeway', () => {
    expect(clawSessionClaims(signed({ iat: now() - 900, exp: now() - 1 }))).toBe('expired');
  });

  it('refuses a token issued before FORCE_LOGOUT_BEFORE', () => {
    const token = signed({ iat: now() - 60, exp: now() + 600 });
    mockConfig.jwt.forceLogoutBefore = now() - 30;
    expect(clawSessionClaims(token)).toBe('expired');
    expect(clawSessionClaims(signed())).toEqual(claims);
  });
});

describe('the login of a route claw-auth may call for a user', () => {
  const allow = (_req: Request, _res: Response, next: NextFunction) => next();
  const refuse = (_req: Request, res: Response) => void res.status(401).json({ error: 'service assertion' });
  /** Runs `login` on a request with `headers`; answers with the admitted user id, or the refusal. */
  const login = (step: (req: Request, res: Response, next: NextFunction) => unknown, headers: Record<string, unknown>) =>
    new Promise<{ user?: string; status?: number; code?: string }>((done) => {
      const req = { method: 'GET', path: '/me', originalUrl: '/api/auth/me', headers, cookies: {} } as unknown as Request;
      let status = 200;
      const res = {
        setHeader: () => res,
        cookie: () => res,
        status: (code: number) => ((status = code), res),
        json: (body: { code?: string }) => done({ status, code: body.code }),
      };
      step(req, res as unknown as Response, () => done({ user: req.user?.id }));
    });
  const token = () => ({ [CLAW_SESSION_HEADER]: mintClawSessionToken(claims, 900) });

  it('admits the token with the service assertion', async () => {
    expect(await login(authMiddleware.authenticateSessionOrClaw(allow), token())).toEqual({ user: 'u-1' });
  });

  it('refuses the token when the service assertion is refused', async () => {
    expect(await login(authMiddleware.authenticateSessionOrClaw(refuse as never), token())).toMatchObject({ status: 401 });
    expect(mockLoadUser).not.toHaveBeenCalled();
  });

  it('does not read the token on the ordinary login, which every other route has', async () => {
    expect(await login((...step) => authMiddleware.authenticate(...step), token())).toMatchObject({ status: 401, code: 'TOKEN_MISSING' });
  });

  it('refuses a logged-out session', async () => {
    mockIsSessionRevoked.mockResolvedValue(true);
    expect(await login(authMiddleware.authenticateSessionOrClaw(allow), token())).toMatchObject({ status: 401, code: 'SESSION_REVOKED' });
  });

  it("refuses a request for another workspace than the token's", async () => {
    expect(await login(authMiddleware.authenticateSessionOrClaw(allow), { ...token(), 'x-workspace-id': 'ws-2' })).toMatchObject({ status: 401, code: 'TOKEN_INVALID' });
  });
});
