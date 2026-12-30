import { CollectionRole } from '@xyne/shared';
import { zql } from '../../queries';
import type { AnyTransaction } from '../../unreadableTransaction';

const COLLECTION_ROLE_RANK: Record<CollectionRole, number> = {
  [CollectionRole.VIEWER]: 1,
  [CollectionRole.EDITOR]: 2,
  [CollectionRole.OWNER]: 3,
};

/**
 * Resolve a user's CollectionRole on a collection from its collection_permissions
 * rows, considering a direct grant (userId), a grant made to a group they
 * belong to (userGroupId), or a grant made to a channel they participate in
 * (channelId — always VIEWER, enforced at grant time, but still needs to be
 * visible here so a channel-only Viewer can exercise "any role can share").
 * Mirrors collectionAccess.ts's resolveCollectionAccess read-side resolution,
 * via Zero's tx instead of Prisma so mutators see the transaction's own
 * consistent view. Membership is resolved at check-time, not fanned out into
 * per-member rows — one group/channel-scoped row keeps covering every
 * current+future member.
 */
export async function resolveCollectionPermissionRole(
  tx: AnyTransaction,
  collectionId: string,
  userId: string,
): Promise<CollectionRole | null> {
  const permissions = await tx.run(zql.collection_permissions.where('collectionId', collectionId));
  const groupIds = new Set(
    (await tx.run(zql.user_group_mappings.where('userId', userId))).map(m => m.userGroupId),
  );
  const channelIds = new Set(
    (await tx.run(zql.channel_participants.where('userId', userId))).map(cp => cp.channelId),
  );

  let role: CollectionRole | null = null;
  for (const p of permissions) {
    const matches =
      p.userId === userId ||
      (p.userGroupId !== null && groupIds.has(p.userGroupId)) ||
      (p.channelId !== null && channelIds.has(p.channelId));
    if (!matches) continue;
    const candidate = p.role as CollectionRole;
    if (!role || COLLECTION_ROLE_RANK[candidate] > COLLECTION_ROLE_RANK[role]) role = candidate;
  }
  return role;
}
