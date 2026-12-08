import { transaction } from '../base';
import { CollectionRepository } from '@/database/repositories/collectionRepository';
import { CollectionRole } from '@xyne/shared';

export function updateCollectionTx(self: CollectionRepository, data: { name?: string; permissions?: { userId?: string; userGroupId?: string; role: CollectionRole; canShare?: boolean; }[]; }, collectionId: string) {
  return transaction(['Collection', 'CollectionPermission'], 'updateCollection: collection rename with permission wipe and recreate must commit atomically; tx is not ACL-wrapped', self.db, async (tx) => {
      if (data.name) {
          await tx.collection.update({ where: { id: collectionId }, data: { name: data.name } });
      }
      await tx.collectionPermission.deleteMany({ where: { collectionId } });
      if (data.permissions && data.permissions.length > 0) {
          const now = new Date();
          const collection = await tx.collection.findUniqueOrThrow({
              where: { id: collectionId },
              select: { workspaceId: true },
          });
          await tx.collectionPermission.createMany({
              data: data.permissions.map(p => ({
                  collectionId,
                  workspaceId: collection.workspaceId,
                  userId: p.userId,
                  userGroupId: p.userGroupId,
                  role: p.role,
                  canShare: p.canShare || false,
                  createdAt: now,
              })),
          });
      }
      return await tx.collection.findUniqueOrThrow({
          where: { id: collectionId },
          include: { permissions: true },
      });
  });
}
