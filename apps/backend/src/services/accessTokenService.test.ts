jest.mock('@/config/env', () => ({
  config: { env: 'test', session: { expiryDays: 30 }, jwt: { secret: 'x'.repeat(32), expirationSeconds: 900 } },
}));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

import { mintAccessToken } from './accessTokenService';
import { jwtService } from './jwtService';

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
