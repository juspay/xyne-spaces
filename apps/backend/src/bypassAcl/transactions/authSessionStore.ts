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
  revokedStatus: AuthSessionStatus;
  /** Why the device's previous active session is being revoked. */
  revokeReason: string;
  platform: string;
  refreshTokenExpiry: Date;
  deviceInfo: string;
  /** Workspace the session lands in; stamped as the session's first access row. */
  workspaceId: string;
}

/** Auth sessions a revoke just ended, with every workspace access row they had. */
export interface RevokedAuthSessions {
  sessionIds: string[];
  workspaceAccessIds: string[];
}

const noneRevoked = (): RevokedAuthSessions => ({ sessionIds: [], workspaceAccessIds: [] });

/**
 * Revoke the device's active auth session and create its replacement, with its first
 * workspace access row, atomically. Returns the new session, its access row id and what
 * was superseded.
 */
export function replaceActiveAuthSessionTx(input: ReplaceActiveAuthSessionInput) {
  return transaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'login: revoking the device\'s previous active auth session and creating the new one must commit atomically; tx is not ACL-wrapped',
    db,
    async tx => {
      const superseded = await revokeMatchingAuthSessions(
        tx,
        { orgMemberId: input.orgMemberId, deviceKey: input.deviceKey },
        input.status,
        input.revokedStatus,
        input.revokeReason,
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
 * Record that an auth session entered a workspace and return the access row. Idempotent;
 * never reactivates a revoked row (the returned status says so).
 */
export function recordWorkspaceAccessTx(authSessionId: string, workspaceId: string, status: AuthSessionStatus) {
  return transaction(
    ['AuthSessionWorkspaceAccess'],
    'refresh/switch: stamping the workspace an org-scoped auth session entered; table is unscoped',
    db,
    tx =>
      tx.authSessionWorkspaceAccess.upsert({
        where: { authSessionId_workspaceId: { authSessionId, workspaceId } },
        create: { authSessionId, workspaceId, status },
        update: {},
        select: { id: true, status: true },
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
  revokedStatus: AuthSessionStatus;
  revokeReason: string;
}

/** Revoke every ACTIVE session matching `where` plus its workspace access rows. */
async function revokeMatchingAuthSessions(
  tx: Prisma.TransactionClient,
  where: Prisma.AuthSessionWhereInput,
  activeStatus: AuthSessionStatus,
  revokedStatus: AuthSessionStatus,
  revokeReason: string,
): Promise<RevokedAuthSessions> {
  const active = await tx.authSession.findMany({
    where: { ...where, status: activeStatus },
    select: { id: true, workspaceAccess: { select: { id: true } } },
  });
  if (active.length === 0) return noneRevoked();
  const ids = active.map(row => row.id);
  await tx.authSession.updateMany({
    where: { id: { in: ids } },
    data: { status: revokedStatus, revokedAt: new Date(), revokeReason },
  });
  // Workspace access rows follow their parent session's revocation.
  await tx.authSessionWorkspaceAccess.updateMany({
    where: { authSessionId: { in: ids }, status: activeStatus },
    data: { status: revokedStatus },
  });
  return { sessionIds: ids, workspaceAccessIds: active.flatMap(row => row.workspaceAccess.map(access => access.id)) };
}

/**
 * Revoke the device's active auth session(s) and their workspace access rows atomically.
 * Matches by session id, presented xs hash and/or (orgMemberId, deviceKey).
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
      if (matchers.length === 0) return noneRevoked();
      return revokeMatchingAuthSessions(tx, { OR: matchers }, input.activeStatus, input.revokedStatus, input.revokeReason);
    },
  );
}

/** Revoke every active auth session of an org member (password change/reset, deactivation). */
export function revokeAuthSessionsForOrgMemberTx(
  orgMemberId: string,
  activeStatus: AuthSessionStatus,
  revokedStatus: AuthSessionStatus,
  revokeReason: string,
) {
  return transaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'revoke-all: signing an org member out of every device must revoke sessions and access rows atomically; tx is not ACL-wrapped',
    db,
    tx => revokeMatchingAuthSessions(tx, { orgMemberId }, activeStatus, revokedStatus, revokeReason),
  );
}

/** Revoke one auth session by id if still active (at most one session). */
export function revokeAuthSessionByIdTx(
  id: string,
  activeStatus: AuthSessionStatus,
  revokedStatus: AuthSessionStatus,
  revokeReason: string,
) {
  return transaction(
    ['AuthSession', 'AuthSessionWorkspaceAccess'],
    'revoke-by-id: revoking a single auth session and its access rows atomically; tx is not ACL-wrapped',
    db,
    tx => revokeMatchingAuthSessions(tx, { id }, activeStatus, revokedStatus, revokeReason),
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
