import { transaction } from '../base';
import { WorkspaceRepository } from '@/database/repositories/workspaces';
// no user token for the new workspace
// import { getEncryptionProvider } from '@/services/encryption';
import { WorkspaceType } from '@xyne/shared';
import { Prisma } from '@prisma/client';


export function createTx(self: WorkspaceRepository, data: Prisma.WorkspaceCreateInput) {
  return transaction(['Workspace'], 'create: workspace creation must commit atomically; tx is not ACL-wrapped', self.db, async (tx) => {
    const workspace = await tx.workspace.create({
      data: {
        ...data,
        workspaceType: (data as any).workspaceType ?? WorkspaceType.ENTERPRISE,
      },
    });
    // no user token for the new workspace
    // await getEncryptionProvider().provisionEntity({
    //   entityId: workspace.id,
    //   orgId: workspace.orgId,
    //   entityType: 'WORKSPACE',
    // });
    // await getEncryptionProvider().provisionEntity({
    //   entityId: workspace.id,
    //   orgId: workspace.orgId,
    //   entityType: 'WORKSPACE_STORAGE',
    // });
    // await getEncryptionProvider().provisionEntity({
    //   entityId: workspace.id,
    //   orgId: workspace.orgId,
    //   entityType: 'WORKSPACE_CALLS',
    // });
    // await getEncryptionProvider().provisionEntity({
    //   entityId: workspace.id,
    //   orgId: workspace.orgId,
    //   entityType: 'WORKSPACE_CANVAS',
    // });
    return workspace;
  });
}
