/**
 * Owners for workflows, folders and credentials made before per-resource roles existed
 * (POST /workflows-v2/maintenance/backfill-owners). Their creator was never stored, so the
 * workspace admin running it names one member, who becomes the owner of every such resource and
 * shares them onward as needed. Each one is also made public, so the workspace keeps seeing it.
 *
 * A resource that already has an owner is left alone. Repeating the call changes nothing more.
 */
import { UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { WORKFLOWS_SCOPE } from './constants';
import type { BackfillResult } from './encryption/backfill';
import { credentialPermissionId } from './permissions';
import { WorkflowResourceRole, WorkflowResourceType } from './rolePolicy';

/** The named owner is not a person in this workspace. */
export class BackfillOwnerNotFoundError extends Error {
  constructor() {
    super('No member of this workspace has that user id');
    this.name = 'BackfillOwnerNotFoundError';
  }
}

type Ownerless = { type: WorkflowResourceType; resourceId: string; rowId: string };

export async function backfillOwners(workspaceId: string, ownerUserId: string): Promise<BackfillResult> {
  const owner = await db.user.findFirst({
    where: { id: ownerUserId, workspaceId },
    select: { userType: true },
  });
  if (!owner || owner.userType !== UserType.USER) throw new BackfillOwnerNotFoundError();

  const [workflows, folders, credentials, owned] = await Promise.all([
    db.workflow.findMany({ where: { workspaceId, ...WORKFLOWS_SCOPE }, select: { id: true } }),
    db.workflowFolder.findMany({ where: { workspaceId }, select: { id: true } }),
    db.workflowCredential.findMany({ where: { workspaceId }, select: { id: true, name: true } }),
    db.workflowResourcePermission.findMany({
      where: {
        workspaceId,
        role: WorkflowResourceRole.Owner,
        resourceType: {
          in: [WorkflowResourceType.Workflow, WorkflowResourceType.Folder, WorkflowResourceType.Credential],
        },
      },
      select: { resourceType: true, resourceId: true },
    }),
  ]);
  const hasOwner = new Set(owned.map((row) => `${row.resourceType}:${row.resourceId}`));

  const all: Ownerless[] = [
    ...workflows.map((w) => ({ type: WorkflowResourceType.Workflow, resourceId: w.id, rowId: w.id })),
    ...folders.map((f) => ({ type: WorkflowResourceType.Folder, resourceId: f.id, rowId: f.id })),
    ...credentials.map((c) => ({
      type: WorkflowResourceType.Credential,
      resourceId: credentialPermissionId(workspaceId, c.name),
      rowId: c.id,
    })),
  ];
  const ownerless = all.filter((item) => !hasOwner.has(`${item.type}:${item.resourceId}`));

  let changed = 0;
  let failed = 0;
  for (const item of ownerless) {
    try {
      await db.$transaction([
        // Upsert: the named user may already hold a lesser role on it; they become its owner.
        db.workflowResourcePermission.upsert({
          where: {
            userId_resourceType_resourceId: {
              userId: ownerUserId,
              resourceType: item.type,
              resourceId: item.resourceId,
            },
          },
          create: {
            workspaceId,
            userId: ownerUserId,
            resourceType: item.type,
            resourceId: item.resourceId,
            role: WorkflowResourceRole.Owner,
          },
          update: { role: WorkflowResourceRole.Owner },
        }),
        makePublic(item, workspaceId),
      ]);
      changed += 1;
    } catch {
      failed += 1;
    }
  }

  return { scanned: all.length, changed, skipped: all.length - ownerless.length, failed, next: null };
}

const makePublic = (item: Ownerless, workspaceId: string) => {
  switch (item.type) {
    case WorkflowResourceType.Workflow:
      return db.workflow.updateMany({ where: { id: item.rowId, workspaceId }, data: { isPublic: true } });
    case WorkflowResourceType.Folder:
      return db.workflowFolder.updateMany({ where: { id: item.rowId, workspaceId }, data: { isPublic: true } });
    default:
      return db.workflowCredential.updateMany({ where: { id: item.rowId, workspaceId }, data: { isPublic: true } });
  }
};
