import type { Prisma } from '@prisma/client';
import { UserType } from '@xyne/shared';
import { transaction } from '../base';
import { db } from '@/database/client';
import type { DbTx } from '@/database/db';
import { logger } from '@/utils/logger';
import { APPROVAL_STEP, gateKey } from '@/workflowsV2/permissions';
import type { StepAssigneeMap } from '@/workflowsV2/stepAssignees';
import { WORKFLOWS_TYPE } from '@/workflowsV2/constants';
import { versionColumns } from '@/workflowsV2/utils';
import type { ExecutionOrigin, ResourceAttributes, WorkflowVersionRecord } from '@xyne/workflow-sdk';


export function createExecutionTx(workspaceId: string, data: { workflowId: string; status: string; context: string; sourceExecutionId?: string; fireAt?: Date; origin?: ExecutionOrigin; workflowVersion?: number | null; attributes: ResourceAttributes<"workflow">; }) {
  return transaction(['WorkflowExecution', 'WorkflowExecutionState'], 'createExecution: workflow execution row and its initial execution state must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const created = await tx.workflowExecution.create({
      data: {
        workspaceId,
        workflowId: data.workflowId,
        workflowType: WORKFLOWS_TYPE,
        status: data.status,
        ...(data.sourceExecutionId
          ? { parentWorkflowExecutionId: data.sourceExecutionId, tag: 'rerun' }
          : { tag: 'root' }),
      },
      select: { id: true },
    });

    await tx.workflowExecutionState.create({
      data: {
        workflowExecutionId: created.id,
        workspaceId,
        context: data.context,
        currentStepIndex: 0,
        ...(data.fireAt !== undefined ? { fireAt: data.fireAt } : {}),
        ...(data.origin !== undefined ? { origin: JSON.stringify(data.origin) } : {}),
        ...(data.workflowVersion != null ? { workflowVersion: data.workflowVersion } : {}),
      },
    });

    return created;
  });
}

/**
 * A new SDK workflow and its creator's owner row commit together, so a workflow never exists
 * without the grant that lets its creator see it. With no creator to name, the workflow is made
 * public instead of becoming invisible to everyone.
 */
export function createWorkflowWithOwnerTx(
  workspaceId: string,
  ownerUserId: string | undefined,
  data: Omit<Prisma.WorkflowUncheckedCreateInput, 'workspaceId' | 'isPublic'>,
  assignees: StepAssigneeMap | null,
) {
  return transaction(['Workflow', 'WorkflowResourcePermission', 'User'], 'createWorkflow: workflow row, its owner grant and its step approvers must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const created = await tx.workflow.create({
      data: { ...data, workspaceId, isPublic: ownerUserId === undefined },
      select: { id: true },
    });
    if (ownerUserId !== undefined) {
      await tx.workflowResourcePermission.create({
        data: { workspaceId, userId: ownerUserId, resourceType: 'workflow', resourceId: created.id, role: 'owner' },
      });
    }
    await syncStepAssigneesTx(tx, workspaceId, created.id, assignees);
    return created;
  });
}

/**
 * A workflow's definition and its step approvers change together, so the stored approvers are
 * always the ones the saved definition names. Only for a write that carries a definition: a
 * rename or a folder move leaves approvers alone. `assignees` null (an unreadable definition)
 * leaves them as they are.
 */
export function updateWorkflowWithAssigneesTx(
  id: string,
  where: Prisma.WorkflowWhereInput,
  patch: Prisma.WorkflowUpdateManyMutationInput,
  assignees: StepAssigneeMap | null,
) {
  return transaction(['Workflow', 'WorkflowResourcePermission', 'User'], 'updateWorkflow: a definition and the step approvers it names must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const row = await tx.workflow.findFirst({ where: { ...where, id }, select: { workspaceId: true } });
    if (!row) return;
    await tx.workflow.updateMany({ where: { ...where, id, workspaceId: row.workspaceId }, data: patch });
    await syncStepAssigneesTx(tx, row.workspaceId, id, assignees);
  });
}

/**
 * Publish a workflow's draft version: the version row, the workflow's own definition and its step
 * approvers change together. False, with nothing changed, when it is already published or was
 * written to after it was read (its revision is not `replaces` any more).
 */
export function publishWorkflowVersionTx(
  where: Prisma.WorkflowWhereInput,
  version: WorkflowVersionRecord,
  replaces: number,
  patch: Prisma.WorkflowUpdateManyMutationInput,
  assignees: StepAssigneeMap | null,
): Promise<boolean> {
  const { workflowId, version: number, config } = version;
  return transaction(['Workflow', 'WorkflowVersion', 'WorkflowResourcePermission', 'User'], 'publishWorkflowVersion: the version, the live definition and its step approvers must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const row = await tx.workflow.findFirst({ where: { ...where, id: workflowId }, select: { workspaceId: true } });
    if (!row) return false;
    const { workspaceId } = row;
    const { count } = await tx.workflowVersion.updateMany({
      where: { workspaceId, workflowId, version: number, publishedAt: null, revision: replaces },
      data: versionColumns(version),
    });
    if (count === 0) return false;
    await tx.workflow.updateMany({ where: { ...where, id: workflowId, workspaceId }, data: patch });
    await syncStepAssigneesTx(tx, workspaceId, workflowId, assignees, idsIn(config));
    return true;
  });
}

/** Every `id` in a definition, its steps' among them. */
const idsIn = (config: string): Set<string> => {
  const ids = new Set<string>();
  JSON.parse(config, (key, value: unknown) => {
    if (key === 'id' && typeof value === 'string') ids.add(value);
    return value;
  });
  return ids;
};

/**
 * Make a workflow's approver rows match what its definition names, exactly: replace-all, so a
 * cleared or deleted step loses its rows. With `only`, the rows of steps not in it stay: a run
 * waiting on an earlier version still needs the approvers of a step the new one dropped. An email that is not a person in this workspace is
 * skipped and logged, never fatal. As xyne-search's syncAssigneesFromConfig.
 */
async function syncStepAssigneesTx(
  tx: DbTx,
  workspaceId: string,
  workflowId: string,
  assignees: StepAssigneeMap | null,
  only?: ReadonlySet<string>,
): Promise<void> {
  if (assignees === null) return;

  await tx.workflowResourcePermission.deleteMany({
    where: {
      workspaceId,
      resourceType: APPROVAL_STEP,
      resourceId: only
        ? { in: [...only].map((stepId) => gateKey(workflowId, stepId)) }
        : { startsWith: `${workflowId}:` },
    },
  });
  if (assignees.size === 0) return;

  const everyEmail = [...new Set([...assignees.values()].flat())];
  const people = await tx.user.findMany({
    where: {
      workspaceId,
      userType: UserType.USER,
      OR: everyEmail.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })),
    },
    select: { id: true, email: true },
  });
  const idByEmail = new Map(people.map((person) => [person.email.toLowerCase(), person.id]));

  const unresolved = everyEmail.filter((email) => !idByEmail.has(email));
  if (unresolved.length > 0) {
    logger.warn(
      `[workflows] workflow ${workflowId}: ${unresolved.length} step approver(s) are not people in this workspace and were skipped`,
    );
  }

  const rows = [...assignees].flatMap(([stepId, emails]) =>
    emails.flatMap((email) => {
      const userId = idByEmail.get(email);
      return userId
        ? [{ workspaceId, userId, resourceType: APPROVAL_STEP, resourceId: gateKey(workflowId, stepId), role: 'editor' }]
        : [];
    }),
  );
  if (rows.length > 0) {
    await tx.workflowResourcePermission.createMany({ data: rows, skipDuplicates: true });
  }
}

/** The rows of a credential's workflow allow-list, for a nested create. */
const accessRows = (workspaceId: string, workflowIds: readonly string[], at: Date) =>
  workflowIds.map((workflowId) => ({ workspaceId, workflowId, createdAt: at }));

/**
 * As {@link createWorkflowWithOwnerTx}, for a credential: its row, its creator's owner grant
 * (resourceId `<workspaceId>:<name>`, permissions.credentialPermissionId) and its workflow
 * allow-list commit together. Without a list no workflow may use it until one is set.
 */
export function createCredentialWithOwnerTx(
  workspaceId: string,
  ownerUserId: string | undefined,
  data: Omit<Prisma.WorkflowCredentialUncheckedCreateInput, 'workspaceId' | 'isPublic' | 'workflowAccess'>,
  allowedWorkflowIds: readonly string[]
): Promise<{ id: string }> {
  return transaction(['WorkflowCredential', 'WorkflowResourcePermission', 'WorkflowCredentialAccess'], 'createCredential: credential row, its owner grant and its workflow allow-list must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const created = await tx.workflowCredential.create({
      data: { ...data, workspaceId, isPublic: ownerUserId === undefined },
      select: { id: true },
    });
    // Rows written on their own: a nested create here is too deep for the type checker.
    await tx.workflowCredentialAccess.createMany({
      data: accessRows(workspaceId, allowedWorkflowIds, new Date(data.createdAt)).map((row) => ({
        ...row,
        credentialId: created.id,
      })),
    });
    if (ownerUserId !== undefined) {
      await tx.workflowResourcePermission.create({
        data: {
          workspaceId,
          userId: ownerUserId,
          resourceType: 'credential',
          resourceId: `${workspaceId}:${data.name}`,
          role: 'owner',
        },
      });
    }
    return created;
  });
}

/** Replace a credential's workflow allow-list: from now on only these workflows may use it, none when empty. */
export function replaceCredentialAccessTx(
  workspaceId: string,
  credentialId: string,
  workflowIds: readonly string[]
): Promise<void> {
  return transaction(['WorkflowCredential', 'WorkflowCredentialAccess'], 'updateCredentialAccess: the old allow-list goes and the new one comes in together; tx is not ACL-wrapped', db, async (tx) => {
    const now = new Date();
    await tx.workflowCredentialAccess.deleteMany({ where: { workspaceId, credentialId } });
    // Rows written on their own: a nested create here is too deep for the type checker.
    await tx.workflowCredentialAccess.createMany({
      data: accessRows(workspaceId, workflowIds, now).map((row) => ({ ...row, credentialId })),
    });
    await tx.workflowCredential.update({ where: { id: credentialId }, data: { updatedAt: now } });
  });
}

/** As {@link createWorkflowWithOwnerTx}, for a folder. */
export function createFolderWithOwnerTx(
  workspaceId: string,
  ownerUserId: string | undefined,
  data: Omit<Prisma.WorkflowFolderUncheckedCreateInput, 'workspaceId' | 'isPublic'>,
) {
  return transaction(['WorkflowFolder', 'WorkflowResourcePermission'], 'createFolder: folder row and its owner grant must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const created = await tx.workflowFolder.create({
      data: { ...data, workspaceId, isPublic: ownerUserId === undefined },
      select: { id: true },
    });
    if (ownerUserId !== undefined) {
      await tx.workflowResourcePermission.create({
        data: { workspaceId, userId: ownerUserId, resourceType: 'folder', resourceId: created.id, role: 'owner' },
      });
    }
    return created;
  });
}
