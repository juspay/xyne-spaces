/**
 * The database half of per-resource roles on SDK workflows, folders and credentials: sdk_resource_permissions.
 * One row per (user, resource); ownership is a row with role 'owner'. `db` scopes every query
 * here to the caller's workspace (database/tenant), and each function also names the workspace
 * itself where it filters, as the persistence adapter does.
 *
 * Policy (what a role allows) is rolePolicy.ts; this file only stores and reads roles.
 */
import { UserType } from '@xyne/shared';
import { db } from '@/database/client';
import { WORKFLOWS_SCOPE } from './constants';
import { isWorkflowResourceRole, WorkflowResourceRole, WorkflowResourceType } from './rolePolicy';

/**
 * A credential's resourceId: its workspace and name, since a name is unique only inside a
 * workspace (as xyne-search's credentialPermissionId).
 */
export const credentialPermissionId = (workspaceId: string, name: string): string =>
  `${workspaceId}:${name}`;

/** `${type}:${id}`, the key of {@link rolesFor}'s map. */
export const roleKey = (type: WorkflowResourceType, id: string): string => `${type}:${id}`;

/**
 * The caller's explicit role on each resource, in one query. A resource missing from the map has
 * no grant (the caller may still see it as a viewer if it is public).
 */
export const rolesFor = async (
  userId: string,
  refs: ReadonlyArray<{ type: WorkflowResourceType; id: string }>
): Promise<Map<string, WorkflowResourceRole>> => {
  if (refs.length === 0) return new Map();
  const rows = await db.workflowResourcePermission.findMany({
    where: {
      userId,
      OR: refs.map((ref) => ({ resourceType: ref.type, resourceId: ref.id })),
    },
    select: { resourceType: true, resourceId: true, role: true },
  });
  const roles = new Map<string, WorkflowResourceRole>();
  for (const row of rows) {
    if (isWorkflowResourceRole(row.role)) {
      roles.set(roleKey(row.resourceType as WorkflowResourceType, row.resourceId), row.role);
    }
  }
  return roles;
};

/** The ids of every resource of `type` the user holds any role on — what a list narrows to, besides public. */
export const grantedIds = async (
  workspaceId: string,
  userId: string,
  type: WorkflowResourceType
): Promise<string[]> => {
  const rows = await db.workflowResourcePermission.findMany({
    where: { workspaceId, userId, resourceType: type },
    select: { resourceId: true },
  });
  return rows.map((row) => row.resourceId);
};

// ── Approvers on a "Wait for human" step (as xyne-search's workflowStepAssignee.ts) ─────────────
// Stored in the same table: resourceType 'approvalStep', resourceId '<workflowId>:<configStepId>',
// role 'editor' (may act). Written from the step's `assignee` field on every save of the workflow
// (bypassAcl/transactions/adaptersPersistence.ts, syncStepAssigneesTx).

/** The resourceType of an approver row. Not a WorkflowResourceType: it is never shared by hand. */
export const APPROVAL_STEP = 'approvalStep';

/** The resourceId of an approver row: the workflow and the CONFIG step id (not the run's node path). */
export const gateKey = (workflowId: string, stepId: string): string => `${workflowId}:${stepId}`;

/**
 * The config step id a parked run's node path names: its last segment, without a frame qualifier.
 * The same rule the SDK uses for an approvalStep ref's `record.stepId`, so a gate in the inbox
 * and the same gate in a permission check find the same row.
 */
export const gateStepId = (nodePath: string): string => {
  const last = nodePath.slice(nodePath.lastIndexOf('/') + 1);
  const colon = last.indexOf(':');
  return colon >= 0 ? last.slice(0, colon) : last;
};

/** The caller's approver rows on any step of these workflows, in one query. */
export const gateGrantsFor = async (
  userId: string,
  workflowIds: readonly string[]
): Promise<Array<{ resourceId: string; role: string }>> => {
  if (workflowIds.length === 0) return [];
  return db.workflowResourcePermission.findMany({
    where: {
      userId,
      resourceType: APPROVAL_STEP,
      OR: workflowIds.map((id) => ({ resourceId: { startsWith: `${id}:` } })),
    },
    select: { resourceId: true, role: true },
  });
};

/** Every step the user is named an approver on, in this workspace — what puts a run in their inbox. */
export const assignedGates = async (
  workspaceId: string,
  userId: string
): Promise<Array<{ workflowId: string; stepId: string }>> => {
  const rows = await db.workflowResourcePermission.findMany({
    where: { workspaceId, userId, resourceType: APPROVAL_STEP },
    select: { resourceId: true },
  });
  return rows.flatMap((row) => {
    const at = row.resourceId.indexOf(':');
    return at > 0
      ? [{ workflowId: row.resourceId.slice(0, at), stepId: row.resourceId.slice(at + 1) }]
      : [];
  });
};

/**
 * An installed app's bot user (APP, or AGENT for a Claw agent). Its calls come through the app
 * routes, which already check the workflow is attached to that install (assertTriggerableWorkflow),
 * so it keeps the workspace-wide access it had before roles existed.
 */
export const isAppBotUser = async (userId: string): Promise<boolean> => {
  const user = await db.user.findUnique({ where: { id: userId }, select: { userType: true } });
  return user?.userType === UserType.APP || user?.userType === UserType.AGENT;
};

/** Add or change a user's role on a resource (share, and the owner row at creation). */
export const grantRole = async (params: {
  workspaceId: string;
  userId: string;
  type: WorkflowResourceType;
  resourceId: string;
  role: WorkflowResourceRole;
}): Promise<void> => {
  await db.workflowResourcePermission.upsert({
    where: {
      userId_resourceType_resourceId: {
        userId: params.userId,
        resourceType: params.type,
        resourceId: params.resourceId,
      },
    },
    create: {
      workspaceId: params.workspaceId,
      userId: params.userId,
      resourceType: params.type,
      resourceId: params.resourceId,
      role: params.role,
    },
    update: { role: params.role },
  });
};

/** Remove a user's role on a resource. The owner row is never removed this way. */
export const revokeRole = async (params: {
  userId: string;
  type: WorkflowResourceType;
  resourceId: string;
}): Promise<void> => {
  await db.workflowResourcePermission.deleteMany({
    where: {
      userId: params.userId,
      resourceType: params.type,
      resourceId: params.resourceId,
      role: { not: WorkflowResourceRole.Owner },
    },
  });
};

/** Everyone holding a role on a resource, with who they are — the share dialog's list. */
export const listGrants = async (
  type: WorkflowResourceType,
  resourceId: string
): Promise<
  Array<{
    userId: string;
    role: WorkflowResourceRole;
    email: string;
    name: string;
    picture: string | null;
  }>
> => {
  const rows = await db.workflowResourcePermission.findMany({
    where: { resourceType: type, resourceId },
    select: {
      userId: true,
      role: true,
      user: { select: { email: true, name: true, displayName: true, picture: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  return rows.flatMap((row) =>
    isWorkflowResourceRole(row.role)
      ? [
          {
            userId: row.userId,
            role: row.role,
            email: row.user.email,
            name: row.user.displayName ?? row.user.name,
            picture: row.user.picture,
          },
        ]
      : []
  );
};

/** Turn workspace-wide visibility on or off. A credential is named by its name, not its resourceId. */
export const setPublic = async (
  type: WorkflowResourceType,
  id: string,
  isPublic: boolean
): Promise<void> => {
  if (type === WorkflowResourceType.Workflow) {
    await db.workflow.updateMany({ where: { id, ...WORKFLOWS_SCOPE }, data: { isPublic } });
  } else if (type === WorkflowResourceType.Credential) {
    await db.workflowCredential.updateMany({
      where: { name: id },
      data: { isPublic, updatedAt: new Date() },
    });
  } else {
    await db.workflowFolder.updateMany({
      where: { id },
      data: { isPublic, updatedAt: new Date() },
    });
  }
};

/** Whether a resource is public, as stored. `null` when it does not exist in this workspace. */
export const readPublic = async (
  type: WorkflowResourceType,
  id: string
): Promise<boolean | null> => {
  const row =
    type === WorkflowResourceType.Workflow
      ? await db.workflow.findFirst({
          where: { id, ...WORKFLOWS_SCOPE },
          select: { isPublic: true },
        })
      : type === WorkflowResourceType.Credential
        ? await db.workflowCredential.findFirst({ where: { name: id }, select: { isPublic: true } })
        : await db.workflowFolder.findFirst({ where: { id }, select: { isPublic: true } });
  return row ? row.isPublic : null;
};

/** Drop every role on a resource that no longer exists. */
export const deleteGrantsFor = async (
  type: WorkflowResourceType,
  resourceId: string
): Promise<void> => {
  await db.workflowResourcePermission.deleteMany({ where: { resourceType: type, resourceId } });
};
