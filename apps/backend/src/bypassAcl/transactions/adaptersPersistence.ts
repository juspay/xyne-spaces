import { sameEmail } from '@/utils/sameEmail';
import type { Prisma, WorkflowVersion } from '@prisma/client';
import { UserType } from '@xyne/shared';
import { transaction } from '../base';
import { db } from '@/database/client';
import type { DbTx } from '@/database/db';
import { logger } from '@/utils/logger';
import { APPROVAL_STEP, gateKey } from '@/workflowsV2/permissions';
import type { StepAssigneeMap } from '@/workflowsV2/stepAssignees';
import { TERMINAL_EXECUTION_STATUSES, WORKFLOWS_TYPE } from '@/workflowsV2/constants';
import { isEditable } from '@/workflowsV2/utils';
import { VersionStatus, type ExecutionOrigin, type ResourceAttributes } from '@xyne/workflow-sdk';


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
 * A new SDK workflow, its first version (a draft) and its creator's owner row commit together, so a workflow never exists
 * without the grant that lets its creator see it. With no creator to name, the workflow is made
 * public instead of becoming invisible to everyone.
 */
export function createWorkflowWithOwnerTx(
  workspaceId: string,
  ownerUserId: string | undefined,
  data: Omit<Prisma.WorkflowUncheckedCreateInput, 'workspaceId' | 'isPublic'>,
  config: string,
  assignees: StepAssigneeMap | null,
) {
  return transaction(['Workflow', 'WorkflowVersion', 'WorkflowResourcePermission', 'User'], 'createWorkflow: workflow row, its first version, its owner grant and its step approvers must commit atomically; tx is not ACL-wrapped', db, async (tx) => {
    const created = await tx.workflow.create({
      data: { ...data, workspaceId, isPublic: ownerUserId === undefined },
      select: { id: true },
    });
    await tx.workflowVersion.create({ data: newDraft(workspaceId, created.id, 1, config) });
    if (ownerUserId !== undefined) {
      await tx.workflowResourcePermission.create({
        data: { workspaceId, userId: ownerUserId, resourceType: 'workflow', resourceId: created.id, role: 'owner' },
      });
    }
    await syncStepAssigneesTx(tx, workspaceId, created.id, assignees);
    return created;
  });
}

const newDraft = (workspaceId: string, workflowId: string, version: number, config: string) => ({
  workspaceId,
  workflowId,
  version,
  status: VersionStatus.DRAFT,
  config,
});

/**
 * Every write to a workflow's versions: the workflow's row is locked first (by changing it), so
 * they happen one after another and what is read here cannot change before the write. `write` gets
 * the workflow's newest version and its live one. Null, with nothing written, when there is no
 * such workflow.
 */
function withVersionsLocked<T>(
  why: string,
  id: string,
  where: Prisma.WorkflowWhereInput,
  patch: Prisma.WorkflowUpdateManyMutationInput,
  write: (tx: DbTx, at: { workspaceId: string; newest: WorkflowVersion | null; live: number | null }) => Promise<T>,
): Promise<T | null> {
  return transaction(['Workflow', 'WorkflowVersion', 'WorkflowExecution', 'WorkflowResourcePermission', 'User'], `${why}; tx is not ACL-wrapped`, db, async (tx) => {
    const row = await tx.workflow.findFirst({ where: { ...where, id }, select: { workspaceId: true } });
    if (!row) return null;
    const { workspaceId } = row;
    await tx.workflow.updateMany({ where: { ...where, id, workspaceId }, data: { ...patch, updatedAt: new Date() } });
    const newest = await tx.workflowVersion.findFirst({ where: { workspaceId, workflowId: id }, orderBy: { version: 'desc' } });
    const live = await tx.workflowVersion.findFirst({ where: { workspaceId, workflowId: id, status: VersionStatus.ACTIVE }, select: { version: true } });
    return write(tx, { workspaceId, newest, live: live?.version ?? null });
  });
}

/**
 * Save a definition into the workflow's editable version, or into a new one after a published one,
 * with whatever else changes on the workflow. While nothing is live its step approvers are the ones
 * the saved definition names; after that they change on publishing. `assignees` null (an unreadable
 * definition) leaves them as they are.
 */
export async function saveDraftVersionTx(
  id: string,
  where: Prisma.WorkflowWhereInput,
  patch: Prisma.WorkflowUpdateManyMutationInput,
  config: string,
  assignees: StepAssigneeMap | null,
): Promise<void> {
  await withVersionsLocked('updateWorkflow: a saved definition and the step approvers it names must commit atomically', id, where, patch, async (tx, { workspaceId, newest, live }) => {
    if (newest && isEditable(newest.status)) {
      await tx.workflowVersion.update({
        where: { workspaceId, workflowId_version: { workflowId: id, version: newest.version } },
        data: { status: VersionStatus.DRAFT, config, submittedBy: null, rejectReason: null },
      });
    } else {
      await tx.workflowVersion.create({ data: newDraft(workspaceId, id, (newest?.version ?? 0) + 1, config) });
    }
    if (live === null) await syncStepAssigneesTx(tx, workspaceId, id, assignees);
  });
}

/** Submit or reject a version. False, with nothing written to it, when its status is no longer `from`. */
export async function setVersionStatusTx(
  id: string,
  where: Prisma.WorkflowWhereInput,
  version: number,
  from: VersionStatus,
  to: VersionStatus,
  extra: { submittedBy?: string; rejectReason?: string } = {},
): Promise<boolean> {
  const done = await withVersionsLocked("setVersionStatus: checked and written under the workflow's lock", id, where, {}, async (tx, { workspaceId }) => {
    const { count } = await tx.workflowVersion.updateMany({
      where: { workspaceId, workflowId: id, version, status: from },
      data: { ...extra, status: to },
    });
    return count === 1;
  });
  return done ?? false;
}

/**
 * Make the editable version the live one, with its step approvers. False, with no version changed,
 * when it is no longer the editable one.
 */
export async function publishVersionTx(
  id: string,
  where: Prisma.WorkflowWhereInput,
  version: number,
  title: string | null,
  assigneesOf: (config: string) => StepAssigneeMap | null,
): Promise<boolean> {
  const done = await withVersionsLocked('publishVersion: the live version, the one it replaces and the step approvers must change together', id, where, {}, async (tx, { workspaceId, newest }) => {
    if (newest?.version !== version || !isEditable(newest.status)) return false;
    // The old one first: only one may be live at any moment.
    await tx.workflowVersion.updateMany({
      where: { workspaceId, workflowId: id, status: VersionStatus.ACTIVE },
      data: { status: VersionStatus.ARCHIVED },
    });
    await tx.workflowVersion.update({
      where: { workspaceId, workflowId_version: { workflowId: id, version } },
      data: { status: VersionStatus.ACTIVE, title, publishedAt: new Date() },
    });
    // A run still under way on an earlier version may wait on a step this one dropped: its approvers stay until the
    // next publish that finds no such run. With none, they lose their access to the workflow's runs now.
    const older = await tx.workflowExecution.findFirst({
      where: {
        workspaceId,
        workflowId: id,
        status: { notIn: [...TERMINAL_EXECUTION_STATUSES, 'SKIPPED'] },
        workflowExecutionState: { workflowVersion: { lt: version } },
      },
      select: { id: true },
    });
    await syncStepAssigneesTx(tx, workspaceId, id, assigneesOf(newest.config), older ? idsIn(newest.config) : undefined);
    return true;
  });
  return done ?? false;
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

  const approvers = { workspaceId, resourceType: APPROVAL_STEP, resourceId: { startsWith: `${workflowId}:` } };
  if (only) {
    // Matched here: a definition can hold more ids than one query takes.
    const kept = await tx.workflowResourcePermission.findMany({ where: approvers, select: { resourceId: true }, distinct: ['resourceId'] });
    const replaced = kept.map(({ resourceId }) => resourceId).filter((key) => only.has(key.slice(workflowId.length + 1)));
    await tx.workflowResourcePermission.deleteMany({ where: { workspaceId, resourceType: APPROVAL_STEP, resourceId: { in: replaced } } });
  } else {
    await tx.workflowResourcePermission.deleteMany({ where: approvers });
  }
  if (assignees.size === 0) return;

  const everyEmail = [...new Set([...assignees.values()].flat())];
  const people = await tx.user.findMany({
    where: {
      workspaceId,
      userType: UserType.USER,
      OR: everyEmail.map((email) => ({ email: sameEmail(email) })),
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
