import type { Prisma } from '@prisma/client';
import { asSystem, transaction } from '../base';
import { db } from '@/database/client';
import type { AuthSessionStatus } from '@/auth/core/sessions/authSessionService';
import type { DbTx } from '@/database/db';
import type { TransitKeyLogin } from '@/services/encryption/types';


/**
 * Auth-session writes run from login, refresh and logout, before any workspace is known, so there is no
 * request context. Open a system scope around the transaction so its queries are not refused as no-context.
 */
function authSessionTransaction<T>(...args: Parameters<typeof transaction<T>>): Promise<T> {
  const [tables, reason] = args;
  return asSystem(tables, reason, async () => await transaction<T>(...args));
}

export interface ReplaceActiveAuthSessionInput {
  orgMemberId: string;
  orgId: string;
  deviceKey: string;
  /** sha256 of the raw xs cookie value. */
  refreshToken: string;
  status: AuthSessionStatus;
  platform: string;
  refreshTokenExpiry: Date;
  deviceInfo: string;
  /** Workspace the session lands in; stamped as the session's first access row. */
  workspaceId: string;
}

/** Auth sessions a revoke just deleted, with every workspace access row (login) they had. */
export interface RevokedAuthSessions {
  sessionIds: string[];
  logins: TransitKeyLogin[];
}

const noneRevoked = (): RevokedAuthSessions => ({ sessionIds: [], logins: [] });

/**
 * Delete the device's active auth session and create its replacement, with its first
 * workspace access row, atomically. Returns the new session, its access row id and what
 * was superseded.
 */
export function replaceActiveAuthSessionTx(input: ReplaceActiveAuthSessionInput) {
  return authSessionTransaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'login: deleting the device\'s previous active auth session and creating the new one must commit atomically; tx is not ACL-wrapped',
    db,
    async tx => {
      const superseded = await revokeMatchingAuthSessions(
        tx,
        { orgMemberId: input.orgMemberId, deviceKey: input.deviceKey },
        input.status,
      );
      const session = await tx.authSession.create({
        data: {
          orgMemberId: input.orgMemberId,
          orgId: input.orgId,
          refreshToken: input.refreshToken,
          deviceKey: input.deviceKey,
          status: input.status,
          platform: input.platform,
          refreshTokenExpiry: input.refreshTokenExpiry,
          deviceInfo: input.deviceInfo,
        },
      });
      const access = await tx.authSessionWorkspaceAccess.create({
        data: { authSessionId: session.id, workspaceId: input.workspaceId, status: input.status },
        select: { id: true },
      });
      return { session, workspaceAccessId: access.id, superseded };
    },
  );
}

/**
 * Record that an auth session entered a workspace and return the access row. Idempotent.
 * Null when the session is gone (revoked sessions are deleted with their access rows), so a
 * revoked session cannot re-enter a workspace.
 */
export function recordWorkspaceAccessTx(authSessionId: string, workspaceId: string, status: AuthSessionStatus) {
  return authSessionTransaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'refresh/switch: stamping the workspace an org-scoped auth session entered; table is unscoped',
    db,
    async tx => {
      const session = await tx.authSession.findFirst({ where: { id: authSessionId, status }, select: { id: true } });
      if (!session) return null;
      return tx.authSessionWorkspaceAccess.upsert({
        where: { authSessionId_workspaceId: { authSessionId, workspaceId } },
        create: { authSessionId, workspaceId, status },
        update: {},
        select: { id: true },
      });
    },
  );
}

export interface RevokeActiveAuthSessionsInput {
  /** The session id from the caller's JWT `sid`, if any. */
  id?: string;
  /** sha256 of the xs cookie the client presented, if any. */
  refreshToken?: string;
  orgMemberId?: string;
  deviceKey?: string;
  activeStatus: AuthSessionStatus;
}

/**
 * Delete auth sessions and their workspace access rows. The access rows go first and
 * explicitly: the database has no foreign key to cascade them yet.
 */
async function deleteAuthSessions(tx: DbTx, ids: string[]): Promise<void> {
  await tx.authSessionWorkspaceAccess.deleteMany({ where: { authSessionId: { in: ids } } });
  await tx.authSession.deleteMany({ where: { id: { in: ids } } });
}

/** Revoke (delete) every ACTIVE session matching `where` plus its workspace access rows. */
async function revokeMatchingAuthSessions(
  tx: DbTx,
  where: Prisma.AuthSessionWhereInput,
  activeStatus: AuthSessionStatus,
): Promise<RevokedAuthSessions> {
  const active = await tx.authSession.findMany({
    where: { ...where, status: activeStatus },
    select: { id: true, workspaceAccess: { select: { id: true, workspaceId: true } } },
  });
  if (active.length === 0) return noneRevoked();
  const ids = active.map(row => row.id);
  await deleteAuthSessions(tx, ids);
  return {
    sessionIds: ids,
    logins: active.flatMap(row => row.workspaceAccess.map(access => ({ workspaceAccessId: access.id, workspaceId: access.workspaceId }))),
  };
}

/**
 * Revoke (delete) the device's active auth session(s) and their workspace access rows atomically.
 * Matches by session id, presented xs hash and/or (orgMemberId, deviceKey).
 */
export function revokeActiveAuthSessionsTx(input: RevokeActiveAuthSessionsInput) {
  const matchers = [
    ...(input.id ? [{ id: input.id }] : []),
    ...(input.refreshToken ? [{ refreshToken: input.refreshToken }] : []),
    ...(input.orgMemberId && input.deviceKey ? [{ orgMemberId: input.orgMemberId, deviceKey: input.deviceKey }] : []),
  ];
  return authSessionTransaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'logout: revoking the device\'s auth session and its workspace access rows must commit atomically; tx is not ACL-wrapped',
    db,
    async tx => {
      if (matchers.length === 0) return noneRevoked();
      return revokeMatchingAuthSessions(tx, { OR: matchers }, input.activeStatus);
    },
  );
}

/** Revoke (delete) every active auth session of an org member (password change/reset, deactivation). */
export function revokeAuthSessionsForOrgMemberTx(orgMemberId: string, activeStatus: AuthSessionStatus) {
  return authSessionTransaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'revoke-all: signing an org member out of every device must revoke sessions and access rows atomically; tx is not ACL-wrapped',
    db,
    tx => revokeMatchingAuthSessions(tx, { orgMemberId }, activeStatus),
  );
}

/**
 * Delete an org member's workspace logins (workspace access rows) in one workspace, as a workspace
 * deactivation ends them: the sessions themselves (and their refresh tokens) still serve the member's other
 * workspaces. Returns the deleted access rows, whose registered transit keys go next.
 */
export function revokeWorkspaceAccessForOrgMemberTx(orgMemberId: string, workspaceId: string) {
  return authSessionTransaction(
    ['AuthSessionWorkspaceAccess'],
    'workspace deactivation: ending an org member\'s logins to one workspace; tx is not ACL-wrapped',
    db,
    async tx => {
      const rows = await tx.authSessionWorkspaceAccess.findMany({
        where: { workspaceId, authSession: { orgMemberId } },
        select: { id: true, authSessionId: true },
      });
      const ids = rows.map(row => row.id);
      if (ids.length > 0) await tx.authSessionWorkspaceAccess.deleteMany({ where: { id: { in: ids } } });
      // The sessions stay live, so `sessionIds` names none; `enteredSessionIds` are the ones that had entered.
      return {
        sessionIds: [],
        logins: ids.map(workspaceAccessId => ({ workspaceAccessId, workspaceId })),
        enteredSessionIds: [...new Set(rows.map(row => row.authSessionId))],
      };
    },
  );
}

/** Revoke (delete) one auth session by id if still active (at most one session). */
export function revokeAuthSessionByIdTx(id: string, activeStatus: AuthSessionStatus) {
  return authSessionTransaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'revoke-by-id: revoking a single auth session and its access rows atomically; tx is not ACL-wrapped',
    db,
    tx => revokeMatchingAuthSessions(tx, { id }, activeStatus),
  );
}

/**
 * Swap the stored refresh-token hash of an active session (SDK SSO rotation).
 * Returns the number of rows updated: 0 when the session is no longer active or the hash already changed.
 */
export function rotateAuthSessionTokenTx(id: string, currentRefreshToken: string, nextRefreshToken: string, activeStatus: AuthSessionStatus) {
  return authSessionTransaction(
    ['AuthSession'],
    'sdk-sso refresh: rotating the refresh-token hash is a compare-and-set on the active row; tx is not ACL-wrapped',
    db,
    async tx => {
      const rotated = await tx.authSession.updateMany({
        where: { id, refreshToken: currentRefreshToken, status: activeStatus },
        data: { refreshToken: nextRefreshToken },
      });
      return rotated.count;
    },
  );
}
