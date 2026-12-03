import type { Prisma } from '@prisma/client';
import { transaction } from '../base';
import { db } from '@/database/client';
import type { AuthSessionStatus } from '@/services/authSessionService';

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
  workspaceId?: string;
}

/** Delete the device's active auth session and create its replacement atomically. */
export function replaceActiveAuthSessionTx(input: ReplaceActiveAuthSessionInput) {
  return transaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'login: deleting the device\'s previous active auth session and creating the new one must commit atomically; tx is not ACL-wrapped',
    db,
    async tx => {
      const previous = await tx.authSession.findMany({
        where: { orgMemberId: input.orgMemberId, deviceKey: input.deviceKey, status: input.status },
        select: { id: true },
      });
      if (previous.length > 0) {
        await deleteAuthSessions(tx, previous.map(row => row.id));
      }
      return tx.authSession.create({
        data: {
          orgMemberId: input.orgMemberId,
          orgId: input.orgId,
          refreshToken: input.refreshToken,
          deviceKey: input.deviceKey,
          status: input.status,
          platform: input.platform,
          refreshTokenExpiry: input.refreshTokenExpiry,
          deviceInfo: input.deviceInfo,
          ...(input.workspaceId && {
            workspaceAccess: { create: { workspaceId: input.workspaceId, status: input.status } },
          }),
        },
      });
    },
  );
}

/** Record that an auth session entered a workspace. Idempotent; never reactivates a revoked row. */
export function recordWorkspaceAccessTx(authSessionId: string, workspaceId: string, status: AuthSessionStatus) {
  return transaction(
    ['AuthSessionWorkspaceAccess'],
    'login/switch: stamping the workspace an org-scoped auth session entered; table is unscoped and write-only',
    db,
    tx =>
      tx.authSessionWorkspaceAccess.upsert({
        where: { authSessionId_workspaceId: { authSessionId, workspaceId } },
        create: { authSessionId, workspaceId, status },
        update: {},
      }),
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
async function deleteAuthSessions(tx: Prisma.TransactionClient, ids: string[]): Promise<void> {
  await tx.authSessionWorkspaceAccess.deleteMany({ where: { authSessionId: { in: ids } } });
  await tx.authSession.deleteMany({ where: { id: { in: ids } } });
}

/** Revoke (delete) every ACTIVE session matching `where` plus its workspace access rows; returns the revoked ids. */
async function revokeMatchingAuthSessions(
  tx: Prisma.TransactionClient,
  where: Prisma.AuthSessionWhereInput,
  activeStatus: AuthSessionStatus,
): Promise<string[]> {
  const active = await tx.authSession.findMany({
    where: { ...where, status: activeStatus },
    select: { id: true },
  });
  if (active.length === 0) return [];
  const ids = active.map(row => row.id);
  await deleteAuthSessions(tx, ids);
  return ids;
}

/**
 * Revoke (delete) the device's active auth session(s) and their workspace access rows atomically.
 * Matches by session id, presented xs hash and/or (orgMemberId, deviceKey). Returns the revoked ids.
 */
export function revokeActiveAuthSessionsTx(input: RevokeActiveAuthSessionsInput) {
  const matchers = [
    ...(input.id ? [{ id: input.id }] : []),
    ...(input.refreshToken ? [{ refreshToken: input.refreshToken }] : []),
    ...(input.orgMemberId && input.deviceKey ? [{ orgMemberId: input.orgMemberId, deviceKey: input.deviceKey }] : []),
  ];
  return transaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'logout: revoking the device\'s auth session and its workspace access rows must commit atomically; tx is not ACL-wrapped',
    db,
    async tx => {
      if (matchers.length === 0) return [];
      return revokeMatchingAuthSessions(tx, { OR: matchers }, input.activeStatus);
    },
  );
}

/** Revoke (delete) every active auth session of an org member (password change/reset, deactivation). Returns the revoked ids. */
export function revokeAuthSessionsForOrgMemberTx(orgMemberId: string, activeStatus: AuthSessionStatus) {
  return transaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'revoke-all: signing an org member out of every device must revoke sessions and access rows atomically; tx is not ACL-wrapped',
    db,
    tx => revokeMatchingAuthSessions(tx, { orgMemberId }, activeStatus),
  );
}

/** Revoke (delete) one auth session by id if still active. Returns the revoked ids (at most one). */
export function revokeAuthSessionByIdTx(id: string, activeStatus: AuthSessionStatus) {
  return transaction(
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
  return transaction(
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
