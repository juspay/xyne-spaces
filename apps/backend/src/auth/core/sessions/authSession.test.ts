const store = {
  recordWorkspaceAccessTx: jest.fn(),
  replaceActiveAuthSessionTx: jest.fn(),
  revokeActiveAuthSessionsTx: jest.fn(),
  revokeAuthSessionByIdTx: jest.fn(),
  revokeAuthSessionsForOrgMemberTx: jest.fn(),
  revokeWorkspaceAccessForOrgMemberTx: jest.fn(),
  rotateAuthSessionTokenTx: jest.fn(),
};
const deleteTransitClientKeys = jest.fn();
const redisSet = jest.fn();
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.mock('@/bypassAcl/transactions/authSessionStore', () => store);
jest.mock('@/services/encryption', () => ({ getEncryptionProvider: () => ({ deleteTransitClientKeys }) }));
jest.mock('@/services/redisService', () => ({ redisService: { set: redisSet, get: jest.fn(), publishAuthSessionsRevoked: jest.fn(async () => undefined) } }));
const ysweetCloseSessions = jest.fn(async () => undefined);
jest.mock('@/utils/ysweetUtils', () => ({
  YSweetHttpError: class extends Error {},
  ysweetCloseSessions,
}));
const db = {
  authSession: { findMany: jest.fn() },
  authSessionWorkspaceAccess: { findMany: jest.fn(), findFirst: jest.fn() },
};
jest.mock('@/database/client', () => ({ db }));
const findLiveWorkspaceAccessRowsAcrossWorkspaces = jest.fn();
const findLiveWorkspaceLogin = jest.fn();
const findWorkspaceLoginsOfSessions = jest.fn();
const findWorkspaceAccessRowsOutsideWorkspace = jest.fn();
jest.mock('@/bypassAcl/serviceLayerServices', () => ({
  findLiveWorkspaceAccessRowsAcrossWorkspaces,
  findLiveWorkspaceLogin,
  findWorkspaceAccessRowsOutsideWorkspace,
  findWorkspaceLoginsOfSessions,
}));
jest.mock('@/config/env', () => ({
  config: { env: 'test', session: { expiryDays: 30 }, jwt: { expirationSeconds: 900 } },
}));
jest.mock('@/utils/logger', () => ({ logger: { child: () => logger } }));

import { authSessionService, AuthSessionRevokeReason, AuthSessionStatus } from '@/auth/core/sessions/authSession';

const req = (headers: Record<string, string> = {}, cookies: Record<string, string> = {}) =>
  ({ headers: { 'x-device-id': 'device-1', ...headers }, cookies, path: '/login' }) as never;
const res = () => ({ cookie: jest.fn(), clearCookie: jest.fn() }) as never;
const logins12 = [{ workspaceAccessId: 'wa-1', workspaceId: 'ws-1' }, { workspaceAccessId: 'wa-2', workspaceId: 'ws-2' }];
const revoked = { sessionIds: ['s-old'], logins: logins12 };

beforeEach(() => {
  jest.clearAllMocks();
  deleteTransitClientKeys.mockResolvedValue(undefined);
  redisSet.mockResolvedValue(true);
});

describe('recordWorkspaceAccess', () => {
  it('returns the access row id while the row is active', async () => {
    store.recordWorkspaceAccessTx.mockResolvedValue({ id: 'wa-1' });
    await expect(authSessionService.recordWorkspaceAccess('s-1', 'ws-1')).resolves.toBe('wa-1');
    expect(store.recordWorkspaceAccessTx).toHaveBeenCalledWith('s-1', 'ws-1', AuthSessionStatus.ACTIVE);
  });

  it('returns null once the session was revoked (deleted)', async () => {
    store.recordWorkspaceAccessTx.mockResolvedValue(null);
    await expect(authSessionService.recordWorkspaceAccess('s-1', 'ws-1')).resolves.toBeNull();
  });

  it('rethrows storage errors', async () => {
    store.recordWorkspaceAccessTx.mockRejectedValue(new Error('db down'));
    await expect(authSessionService.recordWorkspaceAccess('s-1', 'ws-1')).rejects.toThrow('db down');
  });
});

describe('issueOnLogin', () => {
  beforeEach(() => {
    store.replaceActiveAuthSessionTx.mockResolvedValue({
      session: { id: 's-new' },
      workspaceAccessId: 'wa-new',
      superseded: revoked,
    });
  });

  it('returns the landing access row and forgets the superseded sessions\' transit keys', async () => {
    const issued = await authSessionService.issueOnLogin(req(), res(), { orgMemberId: 'm-1', orgId: 'o-1', workspaceId: 'ws-1' });
    expect(issued).toMatchObject({ sessionId: 's-new', workspaceAccessId: 'wa-new' });
    expect(store.replaceActiveAuthSessionTx).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-1' }));
    expect(deleteTransitClientKeys).toHaveBeenCalledWith({ logins: logins12 });
  });

  it('skips the delete when nothing was superseded', async () => {
    store.replaceActiveAuthSessionTx.mockResolvedValue({
      session: { id: 's-new' },
      workspaceAccessId: 'wa-new',
      superseded: { sessionIds: [], logins: [] },
    });
    await authSessionService.issueOnLogin(req(), res(), { orgMemberId: 'm-1', orgId: 'o-1', workspaceId: 'ws-1' });
    expect(deleteTransitClientKeys).not.toHaveBeenCalled();
  });

  it('logs a failed delete without failing the login', async () => {
    deleteTransitClientKeys.mockRejectedValue(new Error('unavailable'));
    await expect(
      authSessionService.issueOnLogin(req(), res(), { orgMemberId: 'm-1', orgId: 'o-1', workspaceId: 'ws-1' }),
    ).resolves.toMatchObject({ sessionId: 's-new' });
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Failed to delete transit keys'),
      expect.objectContaining({ workspaceAccessIds: ['wa-1', 'wa-2'] }),
    );
  });
});

describe('createExternalSession', () => {
  it('returns the access row and forgets the superseded sessions\' transit keys', async () => {
    store.replaceActiveAuthSessionTx.mockResolvedValue({ session: { id: 's-sdk' }, workspaceAccessId: 'wa-sdk', superseded: revoked });
    const issued = await authSessionService.createExternalSession({
      orgMemberId: 'm-1',
      orgId: 'o-1',
      deviceKey: 'sdk-1',
      platform: 'sdk',
      refreshTokenHash: 'hash',
      refreshTokenExpiry: new Date(Date.now() + 60_000),
      workspaceId: 'ws-1',
    });
    expect(issued).toMatchObject({ sessionId: 's-sdk', workspaceAccessId: 'wa-sdk' });
    expect(deleteTransitClientKeys).toHaveBeenCalledWith({ logins: logins12 });
  });
});

describe('revoking sessions deletes their transit keys', () => {
  it('revokeById', async () => {
    store.revokeAuthSessionByIdTx.mockResolvedValue(revoked);
    await expect(authSessionService.revokeById('s-old', AuthSessionRevokeReason.LOGOUT)).resolves.toBe(true);
    expect(redisSet).toHaveBeenCalledWith('auth:revoked-sid:s-old', '1', 900);
    expect(deleteTransitClientKeys).toHaveBeenCalledWith({ logins: logins12 });
  });

  it('revokeAllForOrgMember', async () => {
    store.revokeAuthSessionsForOrgMemberTx.mockResolvedValue({ sessionIds: ['s-a', 's-b'], logins: [{ workspaceAccessId: 'wa-a', workspaceId: 'ws-1' }] });
    await expect(authSessionService.revokeAllForOrgMember('m-1', AuthSessionRevokeReason.PASSWORD_CHANGED)).resolves.toBe(2);
    expect(deleteTransitClientKeys).toHaveBeenCalledWith({ logins: [{ workspaceAccessId: 'wa-a', workspaceId: 'ws-1' }] });
  });

  it('revokeWorkspaceForOrgMember ends that workspace\'s logins, their keys and canvases, and keeps the sessions', async () => {
    store.revokeWorkspaceAccessForOrgMemberTx.mockResolvedValue({
      sessionIds: [],
      logins: [{ workspaceAccessId: 'wa-a', workspaceId: 'ws-1' }, { workspaceAccessId: 'wa-b', workspaceId: 'ws-1' }],
      enteredSessionIds: ['s-a'],
    });
    await expect(authSessionService.revokeWorkspaceForOrgMember('m-1', 'ws-1', AuthSessionRevokeReason.ACCOUNT_DEACTIVATED)).resolves.toBe(2);
    expect(store.revokeWorkspaceAccessForOrgMemberTx).toHaveBeenCalledWith('m-1', 'ws-1');
    expect(deleteTransitClientKeys).toHaveBeenCalledWith({
      logins: [{ workspaceAccessId: 'wa-a', workspaceId: 'ws-1' }, { workspaceAccessId: 'wa-b', workspaceId: 'ws-1' }],
    });
    expect(ysweetCloseSessions).toHaveBeenCalledWith(['s-a']);
    expect(redisSet).not.toHaveBeenCalled();
  });

  it('revokeWorkspaceForOrgMember with no logins there touches nothing', async () => {
    store.revokeWorkspaceAccessForOrgMemberTx.mockResolvedValue({ sessionIds: [], logins: [], enteredSessionIds: [] });
    await expect(authSessionService.revokeWorkspaceForOrgMember('m-1', 'ws-1', AuthSessionRevokeReason.ACCOUNT_DEACTIVATED)).resolves.toBe(0);
    expect(deleteTransitClientKeys).not.toHaveBeenCalled();
    expect(ysweetCloseSessions).not.toHaveBeenCalled();
  });

  it('revokeOnLogout, including the token\'s own sid', async () => {
    store.revokeActiveAuthSessionsTx.mockResolvedValue(revoked);
    await authSessionService.revokeOnLogout(req(), res(), { orgMemberId: 'm-1', sessionId: 's-token' });
    expect(deleteTransitClientKeys).toHaveBeenCalledWith({ logins: logins12 });
  });

  it('revokeOnLogout completes when the delete fails', async () => {
    store.revokeActiveAuthSessionsTx.mockResolvedValue(revoked);
    deleteTransitClientKeys.mockRejectedValue(new Error('unavailable'));
    const reply = res() as unknown as { clearCookie: jest.Mock };
    await expect(authSessionService.revokeOnLogout(req(), reply as never, { orgMemberId: 'm-1' })).resolves.toBe(true);
    expect(reply.clearCookie).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  it('revokeOnLogout answers false when the session row cannot be revoked, after retries', async () => {
    store.revokeActiveAuthSessionsTx.mockRejectedValue(new Error('db down'));
    const reply = res() as unknown as { clearCookie: jest.Mock };
    await expect(authSessionService.revokeOnLogout(req(), reply as never, { orgMemberId: 'm-1', sessionId: 's-token' })).resolves.toBe(false);
    expect(store.revokeActiveAuthSessionsTx).toHaveBeenCalledTimes(3);
    // Nothing is marked or cleared, so the retried sign-out can still name the session.
    expect(redisSet).not.toHaveBeenCalled();
    expect(reply.clearCookie).not.toHaveBeenCalled();
  });

  it('skips the delete when nothing was revoked', async () => {
    store.revokeAuthSessionByIdTx.mockResolvedValue({ sessionIds: [], logins: [] });
    await expect(authSessionService.revokeById('s-gone', AuthSessionRevokeReason.LOGOUT)).resolves.toBe(false);
    expect(deleteTransitClientKeys).not.toHaveBeenCalled();
  });
});

describe('deadTransitKeyOwners', () => {
  it('answers only the logins with no live row', async () => {
    findLiveWorkspaceAccessRowsAcrossWorkspaces.mockResolvedValue([{ id: 'wa-live' }]);
    await expect(authSessionService.deadTransitKeyOwners({ workspaceAccessIds: ['wa-live', 'wa-gone', 'wa-gone'] })).resolves.toEqual({
      workspaceAccessIds: ['wa-gone'],
    });
    expect(findWorkspaceAccessRowsOutsideWorkspace).not.toHaveBeenCalled();
  });

  it('with a workspace, never answers a login whose row is of another workspace', async () => {
    findLiveWorkspaceAccessRowsAcrossWorkspaces.mockResolvedValue([{ id: 'wa-live' }]);
    findWorkspaceAccessRowsOutsideWorkspace.mockResolvedValue([{ id: 'wa-other-ws' }]);
    await expect(
      authSessionService.deadTransitKeyOwners({ workspaceAccessIds: ['wa-live', 'wa-other-ws', 'wa-dead-here', 'wa-deleted'] }, 'ws-1'),
    ).resolves.toEqual({ workspaceAccessIds: ['wa-dead-here', 'wa-deleted'] });
    expect(findWorkspaceAccessRowsOutsideWorkspace).toHaveBeenCalledWith(['wa-live', 'wa-other-ws', 'wa-dead-here', 'wa-deleted'], 'ws-1');
  });
});

describe('workspaceLogins', () => {
  it('answers the sessions with an active access row for the workspace, each with its row id, in one workspace-scoped read', async () => {
    findWorkspaceLoginsOfSessions.mockResolvedValue([{ id: 'wa-1', authSessionId: 's-entered' }]);
    const logins = await authSessionService.workspaceLogins(['s-entered', 's-never', 's-entered'], 'ws-2');
    expect([...logins]).toEqual([['s-entered', 'wa-1']]);
    expect(findWorkspaceLoginsOfSessions).toHaveBeenCalledTimes(1);
    expect(findWorkspaceLoginsOfSessions).toHaveBeenCalledWith(['s-entered', 's-never'], 'ws-2');
    expect(db.authSessionWorkspaceAccess.findMany).not.toHaveBeenCalled();
  });

  it('skips the read without sessions', async () => {
    await expect(authSessionService.workspaceLogins([], 'ws-2')).resolves.toEqual(new Map());
    expect(findWorkspaceLoginsOfSessions).not.toHaveBeenCalled();
  });
});

describe('isLiveWorkspaceLogin', () => {
  it('is live for an active access row of that workspace on a live session', async () => {
    findLiveWorkspaceLogin.mockResolvedValue({ id: 'wa-1' });
    await expect(authSessionService.isLiveWorkspaceLogin('wa-1', 'ws-1')).resolves.toBe(true);
    expect(findLiveWorkspaceLogin).toHaveBeenCalledWith('wa-1', 'ws-1', {
      status: AuthSessionStatus.ACTIVE,
      refreshTokenExpiry: { gt: expect.any(Date) },
    });
    expect(db.authSessionWorkspaceAccess.findFirst).not.toHaveBeenCalled();
  });

  it('is not live when no such row exists: another workspace, a revoked login or an expired session', async () => {
    findLiveWorkspaceLogin.mockResolvedValue(null);
    await expect(authSessionService.isLiveWorkspaceLogin('wa-1', 'ws-2')).resolves.toBe(false);
  });
});
