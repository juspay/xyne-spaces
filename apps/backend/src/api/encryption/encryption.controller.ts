import { api } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';

/** Encryption administration on the typed framework: same answers as the Express handler it replaces. */

const prisma = DatabaseClient.getInstance();

/** POST /encryption/workspaces/backfill-provision: org owner/admin provisions every workspace of the org. */
export const backfillProvisionWorkspaces = controller(api.encryption.workspaces.backfillProvision, async (input) => {
  const user = input.user;
  if (!user) {
    throw new ContractError(401, { error: 'Unauthorized' });
  }

  const canProvisionOrganization = user.orgRole === 'OWNER' || user.orgRole === 'ADMIN';
  if (!canProvisionOrganization) {
    throw new ContractError(403, { error: 'Forbidden', message: `Organization administrator access required` });
  }

  try {
    const currentWorkspaces = await prisma.workspace.findMany({
      where: {
        id: user.workspaceId,
        users: { some: { id: user.id } },
      },
      select: {
        id: true,
        orgId: true,
      },
    });
    if (currentWorkspaces.length === 0) {
      throw new ContractError(403, { error: 'Forbidden', message: 'Workspace access not found' });
    }

    const currentWorkspace = currentWorkspaces[0];
    const workspaces = await prisma.workspace.findMany({
      where: { orgId: currentWorkspace.orgId },
      select: { id: true, orgId: true },
    });

    const results = await getEncryptionProvider().backfillEntities(workspaces.flatMap((workspace) => (
      ['WORKSPACE', 'WORKSPACE_STORAGE', 'WORKSPACE_CALLS', 'WORKSPACE_CANVAS'].map((entityType) => ({
        entityId: workspace.id,
        orgId: workspace.orgId,
        entityType,
      }))
    )));

    return {
      ok: results.every((result) => result.ok),
      results,
    };
  } catch (err) {
    if (err instanceof ContractError) throw err;
    logger.error('Failed to provision workspace encryption', {
      userId: user.id,
      workspaceId: user.workspaceId,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new ContractError(502, {
      error: 'Encryption service unavailable',
      message: 'Failed to provision workspace encryption',
    });
  }
});
