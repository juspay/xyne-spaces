jest.mock('@/config/env', () => ({
  config: { env: 'test', session: { expiryDays: 30 }, jwt: { secret: 'x'.repeat(32), expirationSeconds: 900 } },
}));
// Both pull in @xyne/shared's sync client, which jest cannot parse.
jest.mock('@/services/authSessionService', () => ({
  resolveDevicePlatform: (req: { headers: Record<string, string> }) => (req.headers['x-platform'] === 'mobile' ? 'ios' : 'web'),
}));
jest.mock('@/auth/core/tokens/clawSessionToken', () => ({ CLAW_SESSION_HEADER: 'x-xyne-claw-session', mintClawSessionToken: () => undefined }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

import { clearAccessCookies, mintAccessToken, setAccessCookies } from './accessTokenService';
import { jwtService } from '@/auth/core/tokens/jwtService';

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
