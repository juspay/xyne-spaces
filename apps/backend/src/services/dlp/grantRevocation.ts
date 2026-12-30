// Automatic revocation of reveal grants (DLP spec section 7.7). When a user is removed from a
// place, every active grant of theirs that depends on that place is revoked: in the same database
// transaction for a REST removal, and by a side effect right after the commit for a Zero
// mutation. No event ever creates a grant, and adding the user back does not restore one.
//
// The guarantee is the hourly sweep (revokeGrantsOfInactiveUsers), not the live paths: the live
// revoke makes a removal take effect at once, and the sweep makes sure it happens even when a
// live path is missing or fails. Until either runs the grant gives nothing anyway, because the
// reveal rule checks first that the user may reveal at all and can open the place.
import type { DbTx } from '@/database/db';
import { expireDlpAccessRequests, expireDlpGrants, revokeDlpGrantsOfInactiveUsers, revokeDlpGrantsOfRemovedChannelMembers } from '@/bypassAcl/dlpServices';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { dlpConfigured } from './dlpConfig';
import { dlpMetrics } from './dlpMetrics';
import { revokedNow } from './types';

export type RemovalEvent =
  | { kind: 'CHANNEL'; workspaceId: string; userId: string; channelId: string }
  | { kind: 'WORKSPACE'; workspaceId: string; userId: string }
  | { kind: 'MENTION'; workspaceId: string; userId: string; conversationId: string }
  | { kind: 'GROUP_DELETED'; workspaceId: string; userGroupId: string }
  /** A whole thread is deleted with its participants: every share made in it goes. */
  | { kind: 'CONVERSATION_DELETED'; conversationId: string };

export type RevokeReason = 'MANUAL' | 'REMOVED_FROM_CHANNEL' | 'REMOVED_FROM_WORKSPACE' | 'MENTION_REMOVED' | 'GROUP_DELETED' | 'EXPIRED';

/** Which active grants an event revokes, and the reason recorded on them. */
export function revocationOf(event: RemovalEvent): { reason: RevokeReason; where: Record<string, string> } {
  switch (event.kind) {
    case 'CHANNEL':
      // channelId is filled for CHANNEL and CONVERSATION grants, so both go.
      return { reason: 'REMOVED_FROM_CHANNEL', where: { userId: event.userId, channelId: event.channelId } };
    case 'WORKSPACE':
      return { reason: 'REMOVED_FROM_WORKSPACE', where: { userId: event.userId } };
    case 'MENTION':
      return {
        reason: 'MENTION_REMOVED',
        where: { userId: event.userId, scopeType: 'CONVERSATION', scopeId: event.conversationId, source: 'MENTION' },
      };
    case 'GROUP_DELETED':
      return { reason: 'GROUP_DELETED', where: { userGroupId: event.userGroupId } };
    case 'CONVERSATION_DELETED':
      return { reason: 'MENTION_REMOVED', where: { scopeType: 'CONVERSATION', scopeId: event.conversationId, source: 'MENTION' } };
  }
}

/**
 * Revokes, on the caller's Prisma transaction (or client), the active grants `event` makes
 * invalid. One UPDATE; returns how many grants it revoked. Zero mutations reach it through
 * revokeGrantsAfterZeroRemoval below, with the same rules.
 */
export async function revokeGrantsOnRemoval(tx: Pick<DbTx, 'piiRevealGrant'>, event: RemovalEvent): Promise<number> {
  const { reason, where } = revocationOf(event);
  const { count } = await tx.piiRevealGrant.updateMany({
    where: { ...('workspaceId' in event && { workspaceId: event.workspaceId }), revokedAt: null, ...where },
    data: revokedNow('system', reason),
  });
  if (count > 0) {
    dlpMetrics.grantsRevoked(reason, count);
  }
  return count;
}

/**
 * A grant the sweep revoked is one a live path should have revoked when the user was removed and
 * did not: a removal path without the revoke call, or a revoke that failed three times. It is
 * counted on its own and logged, so an alert can say that a live path is missing its revoke.
 */
function missedByLivePath(workspaceId: string, reason: RevokeReason, count: number): void {
  dlpMetrics.grantsRevokedBySweeper(reason, count);
  logger.warn('[dlp] the hourly sweep revoked grants a live removal did not', { workspaceId, reason, count });
}

/**
 * The hourly pass. It revokes grants past their end date (reason EXPIRED; the reveal rule has
 * ignored them since that moment) and cancels access requests left pending for 30 days. Then the
 * safety net: active grants whose user is no longer active in the workspace or has a role that
 * never reveals, and channel-tied grants whose user can no longer open the channel.
 */
export async function revokeGrantsOfInactiveUsers(workspaceId: string): Promise<number> {
  const expired = await expireDlpGrants(workspaceId);
  if (expired > 0) {
    dlpMetrics.grantsRevoked('EXPIRED', expired);
  }
  await expireDlpAccessRequests(workspaceId);
  const left = await revokeDlpGrantsOfInactiveUsers(workspaceId);
  if (left > 0) {
    dlpMetrics.grantsRevoked('REMOVED_FROM_WORKSPACE', left);
    missedByLivePath(workspaceId, 'REMOVED_FROM_WORKSPACE', left);
  }
  const removed = await revokeDlpGrantsOfRemovedChannelMembers(workspaceId);
  if (removed > 0) {
    dlpMetrics.grantsRevoked('REMOVED_FROM_CHANNEL', removed);
    missedByLivePath(workspaceId, 'REMOVED_FROM_CHANNEL', removed);
  }
  return expired + left + removed;
}

const REVOKE_ATTEMPTS = 3;
const REVOKE_RETRY_MS = 500;

/**
 * The Zero side of automatic revocation. A Zero mutation that removes a user from a channel, a
 * mention, a group or the workspace queues a side effect (zero/side-effects), and its handler
 * calls this after the mutation has committed. So the revoke follows the removal by a moment
 * instead of sharing its transaction; a reveal in that moment is still refused, because the
 * reveal rules check the user's membership first and a grant never opens a place the user is no
 * longer in. The revoke is tried three times here; if all fail, the sweeper's hourly pass
 * (revokeGrantsOfInactiveUsers) revokes the grants of users who left the workspace or can no
 * longer open the grant's channel. Never throws.
 */
export async function revokeGrantsAfterZeroRemoval(event: RemovalEvent): Promise<void> {
  if (!dlpConfigured()) {
    return;
  }
  for (let attempt = 1; attempt <= REVOKE_ATTEMPTS; attempt++) {
    try {
      await revokeGrantsOnRemoval(db, event);
      return;
    } catch (error) {
      logger.error('[dlp] could not revoke reveal grants after a removal', { kind: event.kind, attempt, error: error instanceof Error ? error.message : String(error) });
      if (attempt < REVOKE_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, REVOKE_RETRY_MS * attempt));
      }
    }
  }
}
