const JWT_SECRET = 'session-secret-0123456789abcdef0123456789';
const GUEST_TOKEN_SECRET = 'guest-secret-0123456789abcdef0123456789ab';

const config = { jwt: { secret: JWT_SECRET }, guestToken: { secret: GUEST_TOKEN_SECRET } };
const loadGuestTokenRows = jest.fn();
const warn = jest.fn();

jest.mock('@xyne/shared', () => ({
  OrgRole: { GUEST: 'GUEST' },
  UserStatus: { ACTIVE: 'ACTIVE' },
  WorkspaceRole: { GUEST: 'GUEST' },
}));
jest.mock('@/config/env', () => ({ config }));
jest.mock('@/bypassAcl/appGuestServices', () => ({ loadGuestTokenRows }));
jest.mock('@/services/emailDomainPolicy', () => ({ isEmailDomainAllowed: () => true }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn } }));

import jwt from 'jsonwebtoken';
import { mintGuestToken, resolveGuestToken } from './guestToken';

const claims = { sub: 'user-1', workspaceId: 'ws-1', memberId: 'member-1', app: 'inst-1' };
const legacyToken = (overrides: jwt.SignOptions = {}) =>
  jwt.sign(claims, JWT_SECRET, { expiresIn: 3600, audience: 'xyne-spaces-token', issuer: 'xyne', ...overrides });

beforeEach(() => {
  config.jwt.secret = JWT_SECRET;
  config.guestToken.secret = GUEST_TOKEN_SECRET;
  warn.mockClear();
  loadGuestTokenRows.mockResolvedValue({
    user: {
      id: 'user-1',
      providerUserId: 'app:inst-1:guest',
      email: 'guest@example.com',
      name: 'Guest',
      displayName: 'Guest',
      workspaceId: 'ws-1',
      role: 'GUEST',
      orgMemberId: 'member-1',
      status: 'ACTIVE',
      leftAt: null,
      authProvider: null,
    },
    member: { memberId: 'member-1', leftAt: null },
    install: { id: 'inst-1' },
    bot: { workspaceId: 'ws-1', status: 'ACTIVE' },
    permissions: ['guests:write'],
  });
});

describe('guest tokens', () => {
  it('mints with GUEST_TOKEN_SECRET, not JWT_SECRET', () => {
    const { token } = mintGuestToken(claims);
    expect(() => jwt.verify(token, GUEST_TOKEN_SECRET)).not.toThrow();
    expect(() => jwt.verify(token, JWT_SECRET)).toThrow('invalid signature');
  });

  it('resolves a token it minted', async () => {
    const { token } = mintGuestToken(claims);
    await expect(resolveGuestToken(token)).resolves.toMatchObject({ id: 'user-1', workspaceId: 'ws-1' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('still accepts a guest token signed with JWT_SECRET during the transition, and logs it', async () => {
    await expect(resolveGuestToken(legacyToken())).resolves.toMatchObject({ id: 'user-1' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('reports an expired legacy token as expired', async () => {
    await expect(resolveGuestToken(legacyToken({ expiresIn: -10 }))).rejects.toMatchObject({ reason: 'token_expired' });
  });

  it('rejects a JWT_SECRET token for another audience (a user session)', async () => {
    const session = jwt.sign(claims, JWT_SECRET, { expiresIn: 3600, audience: 'xyne-user', issuer: 'xyne' });
    await expect(resolveGuestToken(session)).rejects.toMatchObject({ reason: 'token_invalid' });
  });

  it('rejects a token signed with any other key', async () => {
    const forged = jwt.sign(claims, 'some-other-secret-0123456789abcdef01', { audience: 'xyne-spaces-token', issuer: 'xyne' });
    await expect(resolveGuestToken(forged)).rejects.toMatchObject({ reason: 'token_invalid' });
  });

  it('refuses to mint without GUEST_TOKEN_SECRET, or with one equal to JWT_SECRET', () => {
    config.guestToken.secret = '';
    expect(() => mintGuestToken(claims)).toThrow('GUEST_TOKEN_SECRET');
    config.guestToken.secret = JWT_SECRET;
    expect(() => mintGuestToken(claims)).toThrow('must differ from JWT_SECRET');
  });
});
