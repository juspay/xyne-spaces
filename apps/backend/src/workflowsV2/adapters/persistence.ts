/**
 * `PersistenceAdapter` for `@xyne/workflow-sdk`, over Prisma.
 *
 * SDK workflows are automations with a wider step vocabulary, so this adapter maps
 * onto the EXISTING tables under a third `workflowType` discriminator rather than a
 * parallel set. See `docs/guidelines/workflows/PERSISTENCE.md` for why each table
 * is reused, which columns were added, and — importantly — why several methods below
 * are deliberately empty.
 *
 * Storage map:
 *   workflows        -> public.workflows              (config in `context`, NOT `configuration`)
 *   executions       -> workflow.workflow_executions
 *   execution_states -> workflow.workflow_execution_states
 *   step_records     -> workflow.workflow_steps       (node-paths in `stepName`)
 *   folders          -> workflow.workflow_folders
 *   credentials      -> workflow.workflow_credentials
 *   versions         -> workflow.workflow_versions  (a run's own is on its execution_states row)
 *   trigger_drafts   -> workflow.workflow_trigger_drafts (owner-scoped by XyneFilter.userId)
 *
 * Tenant scoping is belt-and-braces. `db` already ANDs `{ workspaceId }` onto every
 * read and stamps it on insert (see `database/tenant/`), and this adapter ALSO pushes
 * `XyneFilter` into its queries because that is the SDK's contract and the surface the
 * authorizer will extend with sharing. Methods that are genuinely cross-tenant say so
 * and go through bypassAcl — without it the ambient scope silently
 * reduces them to the caller's workspace and they return nothing.
 *
 * @see docs/guidelines/workflows/PERSISTENCE.md
 */
import { randomUUID } from 'node:crypto';
import type {
  AuditEntry,
  AuthSpecificValues,
  CreateCredentialInput,
  CredentialAuthType,
  CredentialListItem,
  CredentialStatus,
  CredentialSummary,
  ExecutionOrigin,
  ExecutionPauseType,
  ExecutionRecord,
  ExecutionStateRecord,
  CursorPage,
  FolderRecord,
  LastRun,
  Paged,
  PendingApprovalFacets,
  PendingApprovalQuery,
  PendingApprovalRow,
  PersistenceAdapter,
  ResolvedCredential,
  ResourceAttributes,
  ScreenAnsweredData,
  StepRecord,
  TemplateData,
  TemplateRecord,
  TriggerDraftRecord,
  TriggerDraftWithWorkflow,
  WorkflowConfig,
  WorkflowContext,
  WorkflowRecord,
  PendingWorkflowRecord,
  WorkflowVersionEvent,
  WorkflowVersionRecord,
  WorkflowVersionSummary,
} from '@xyne/workflow-sdk';
import { ExecutionStatus, GateCategory } from '@xyne/workflow-sdk';
import { isEditableVersion, validateCredentialAuth, validateCredentialValues, VersionStatus, WorkflowStatus } from '@xyne/workflow-sdk';
import type { ApprovalAnalyticsResult } from '@xyne/workflow-sdk/client';
import type { ResumePayload } from '@xyne/workflow-sdk/common';
import type { ConversationFact } from '@xyne/workflow-sdk/conversational-flow';
import type { Prisma } from '@prisma/client';
import { db } from '@/database/client';
import { listAllActiveWorkflowsData } from '@/bypassAcl/appCoreServices';
import {
  findActiveWorkflowsQuery,
  countWorkflowsInFolderQuery,
  workspaceForExecution,
} from '@/bypassAcl/workflowServices';
import { triggerTypeToEventType } from '@/automations/types/workflow-adapter';
import {
  CREDENTIAL_ACTIVE,
  CREDENTIAL_REVOKED,
  CREDENTIAL_SUMMARY_SELECT,
  DEFAULT_FOLDER_ID,
  WORKFLOWS_SCOPE,
  TERMINAL_EXECUTION_STATUSES,
  WORKFLOWS_TYPE,
} from '../constants';
import type { XyneFilter, XyneResourceAttrs } from '../types';
import {
  decodeCursor,
  decodeSeek,
  encodeCursor,
  encodeSeek,
  findStepTitle,
  leafStepId,
  attrsOf,
  parseConfigOrNull,
  readTagsFromMetadata,
  notBacked,
  readNameFromMetadata,
  requireWorkspaceId,
  toCredentialSummary,
  toExecutionRecord,
  toFolderRecord,
  toTemplateRecord,
  toAuditEntry,
  toStepRecord,
  toTriggerDraftRecord,
  toVersionRecord,
  toVersionSummary,
  toWorkflowRecord,
  WITH_LIVE_VERSION,
} from '../utils';
import {
  createCredentialWithOwnerTx,
  createExecutionTx,
  createFolderWithOwnerTx,
  createWorkflowWithOwnerTx,
  publishVersionTx,
  saveDraftVersionTx,
  setVersionStatusTx,
  replaceCredentialAccessTx,
} from '@/bypassAcl/transactions/adaptersPersistence';
import { sealRunJson } from '../encryption/storedRunJson';
import { credentialDataToStore, sendableCredentialValues } from '../encryption/sealedCredential';
import {
  assignedGates,
  credentialPermissionId,
  deleteGrantsFor,
  gateKey,
  gateStepId,
  grantedIds,
} from '../permissions';
import { collectStepAssignees } from '../stepAssignees';
import { WorkflowResourceType } from '../rolePolicy';

/** A template's contents as its row keeps them. */
const templateRow = ({ config, variables, ...rest }: TemplateData) => ({
  ...rest,
  config: JSON.stringify(config),
  variables: JSON.stringify(variables),
});

/** All of a template but its config, which can be large. */
const TEMPLATE_WITHOUT_CONFIG = {
  id: true,
  workspaceId: true,
  name: true,
  description: true,
  variables: true,
  layout: true,
  createdBy: true,
} as const satisfies Prisma.WorkflowTemplateSelect;

/** All of a version but its config, which can be large. */
const VERSION_WITHOUT_CONFIG = {
  workflowId: true,
  version: true,
  status: true,
  title: true,
  publishedAt: true,
  events: true,
  revision: true,
} as const satisfies Prisma.WorkflowVersionSelect;

// ─── Adapter ─────────────────────────────────────────────────────────────────

/** A deleted workflow is ARCHIVED, and hiding it from every list is this adapter's job (the SDK's contract). */
const NOT_ARCHIVED = { status: { not: WorkflowStatus.ARCHIVED } } as const;

/** The caller's own drafts, of workflows not deleted: a deleted workflow's drafts can be neither seen nor run. */
const ownLiveDrafts = (filter: XyneFilter): Prisma.WorkflowTriggerDraftWhereInput => ({
  workspaceId: filter.workspaceId,
  userId: filter.userId,
  workflow: { workspaceId: filter.workspaceId, ...WORKFLOWS_SCOPE, ...NOT_ARCHIVED },
});

/** An execution parked on something external — the state an approval waits in. */
const EXECUTION_EXTERNAL_WAIT = 'EXTERNAL_WAIT';

/** The two states a step itself reports while parked. */
const PARKED_STEP_STATUSES = ['EXTERNAL_WAIT', 'REVIEW_WAIT'] as const;

/** Steps that can be the gate an approver sees — shared by the run filter and the step select. */
const APPROVER_GATE_STEPS: Prisma.WorkflowStepWhereInput = {
  status: { in: [...PARKED_STEP_STATUSES] },
  OR: [{ stepSubType: GateCategory.WaitingOnApprover }, { stepSubType: null }],
};

/**
 * The seek half of a `(createdAt DESC, id DESC)` keyset page: everything sorting
 * strictly after the cursor's position. A tuple comparison rather than an
 * id lookup, so a row leaving the list cannot strand the rows behind it.
 */
const seekTimeDesc = (seek: readonly string[]): Prisma.WorkflowWhereInput => {
  const createdAt = new Date(Number(seek[0]));
  const id = seek[1] ?? '';
  return { OR: [{ createdAt: { lt: createdAt } }, { AND: [{ createdAt }, { id: { lt: id } }] }] };
};

/**
 * Which parked step is the gate a reviewer is looking at.
 *
 * A conditional that is itself waiting is scaffolding around the gate, not the
 * gate, so it is only the answer when nothing else is parked.
 */
const pickGate = <T extends { status: string | null; stepExecutorType: string }>(
  steps: readonly T[],
): T | undefined =>
  steps.find((step) => step.stepExecutorType !== 'conditional') ??
  steps.find((step) => step.status === EXECUTION_EXTERNAL_WAIT);

/** Runs in the approvals queue; mirrors `pickGate`. AND-wrapped: `APPROVER_GATE_STEPS` has its own `OR`. */
const pendingApprovalWhere = (
  visibleWorkflows: Prisma.WorkflowWhereInput,
  workflowIds?: readonly string[],
): Prisma.WorkflowExecutionWhereInput => ({
  ...WORKFLOWS_SCOPE,
  status: EXECUTION_EXTERNAL_WAIT,
  workflow: visibleWorkflows,
  workflowSteps: {
    some: {
      AND: [
        APPROVER_GATE_STEPS,
        { stepName: { not: null } },
        {
          OR: [
            { stepExecutorType: { not: 'conditional' } },
            { status: EXECUTION_EXTERNAL_WAIT },
          ],
        },
      ],
    },
  },
  ...(workflowIds && workflowIds.length > 0 ? { workflowId: { in: [...workflowIds] } } : {}),
});

/**
 * The workflows a caller may see: in their workspace and, for a person, public or one they hold a
 * role on. An app's bot user (`unrestricted`) keeps the whole workspace. The ids come first so the
 * page query stays one indexed read; a user's grants are a short list.
 */
const visibleWorkflowsWhere = async (filter: XyneFilter): Promise<Prisma.WorkflowWhereInput> => {
  if (filter.unrestricted) return { workspaceId: filter.workspaceId, ...WORKFLOWS_SCOPE };
  const ids = await grantedIds(filter.workspaceId, filter.userId, WorkflowResourceType.Workflow);
  return {
    workspaceId: filter.workspaceId,
    ...WORKFLOWS_SCOPE,
    OR: [{ isPublic: true }, ...(ids.length > 0 ? [{ id: { in: ids } }] : [])],
  };
};

/**
 * As {@link visibleWorkflowsWhere}, for credentials: those the caller holds a role on, or public.
 * `unrestricted` here is an app bot or a workspace admin (authorizer.visibleFilter), who see all.
 */
const visibleCredentialsWhere = async (filter: XyneFilter): Promise<Prisma.WorkflowCredentialWhereInput> => {
  if (filter.unrestricted) return { workspaceId: filter.workspaceId };
  const prefix = credentialPermissionId(filter.workspaceId, '');
  const names = (await grantedIds(filter.workspaceId, filter.userId, WorkflowResourceType.Credential))
    .filter((id) => id.startsWith(prefix))
    .map((id) => id.slice(prefix.length));
  return {
    workspaceId: filter.workspaceId,
    OR: [{ isPublic: true }, ...(names.length > 0 ? [{ name: { in: names } }] : [])],
  };
};

/**
 * An allow-list's workflow ids, without repeats, each a workflow of this workspace (archived ones
 * too: they may be restored). Anything else is refused, never stored.
 */
const workspaceWorkflowIds = async (workspaceId: string, ids: readonly string[]): Promise<string[]> => {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return unique;
  const found = await db.workflow.count({ where: { workspaceId, id: { in: unique }, ...WORKFLOWS_SCOPE } });
  if (found !== unique.length) throw new Error('Every workflow on a credential allow-list must be a workflow of this workspace');
  return unique;
};

/** Whether a credential's allow-list names this workflow. No workflow: not allowed. */
const allowsWorkflow = async (workspaceId: string, credentialId: string, workflowId: string | undefined): Promise<boolean> =>
  workflowId !== undefined &&
  (await db.workflowCredentialAccess.findFirst({ where: { workspaceId, credentialId, workflowId }, select: { workflowId: true } })) !== null;

/** The host attributes a credential carries: its tenant and whether it is public (authorizer.ts). */
const credentialAttrs = (row: { workspaceId: string; isPublic: boolean }): XyneResourceAttrs => ({
  workspaceId: row.workspaceId,
  isPublic: row.isPublic,
});

/** As {@link visibleWorkflowsWhere}, for folders. */
const visibleFoldersWhere = async (filter: XyneFilter): Promise<Prisma.WorkflowFolderWhereInput> => {
  if (filter.unrestricted) return { workspaceId: filter.workspaceId };
  const ids = await grantedIds(filter.workspaceId, filter.userId, WorkflowResourceType.Folder);
  return {
    workspaceId: filter.workspaceId,
    OR: [{ isPublic: true }, ...(ids.length > 0 ? [{ id: { in: ids } }] : [])],
  };
};

/**
 * Which workflows' parked runs reach a caller's approvals inbox: the ones they can see, plus, as in
 * xyne-search, any workflow with a step they are named an approver on. A run of a workflow they
 * can only reach that way counts only when it is parked on one of THEIR steps (`keep`).
 */
const approvalInboxScope = async (
  filter: XyneFilter,
): Promise<{
  workflows: Prisma.WorkflowWhereInput;
  byApproverOnly: boolean;
  keep: (workflowId: string, isPublic: boolean, stepName: string) => boolean;
}> => {
  const visible = await visibleWorkflowsWhere(filter);
  const assigned = filter.unrestricted ? [] : await assignedGates(filter.workspaceId, filter.userId);
  if (assigned.length === 0) return { workflows: visible, byApproverOnly: false, keep: () => true };

  const granted = new Set(await grantedIds(filter.workspaceId, filter.userId, WorkflowResourceType.Workflow));
  const mine = new Set(assigned.map((gate) => gateKey(gate.workflowId, gate.stepId)));
  return {
    workflows: {
      OR: [
        visible,
        {
          workspaceId: filter.workspaceId,
          ...WORKFLOWS_SCOPE,
          id: { in: [...new Set(assigned.map((gate) => gate.workflowId))] },
        },
      ],
    },
    byApproverOnly: true,
    keep: (workflowId, isPublic, stepName) =>
      isPublic || granted.has(workflowId) || mine.has(gateKey(workflowId, gateStepId(stepName))),
  };
};

interface FailedStep {
  stepName: string;
  error?: string;
}

export class PrismaPersistenceAdapter implements PersistenceAdapter<XyneFilter> {
  // ── Workflow definitions ───────────────────────────────────────────────────

  async getWorkflow(id: string, opts?: { editable?: boolean }): Promise<WorkflowRecord | null> {
    const row = await db.workflow.findFirst({
      where: { id, ...WORKFLOWS_SCOPE },
      // The live one and the editable one: all that are not replaced.
      include: opts?.editable ? { versions: { where: { status: { not: VersionStatus.ARCHIVED } } } } : WITH_LIVE_VERSION,
    });
    if (!row) return null;
    if (!opts?.editable) return toWorkflowRecord(row);
    const editable = row.versions.find(({ status }) => isEditableVersion(status));
    return { ...toWorkflowRecord(row), editable: editable ? toVersionRecord(editable) : null };
  }

  async listWorkflows(
    filter: XyneFilter,
    page: CursorPage & { folderId?: string },
  ): Promise<Paged<WorkflowRecord>> {
    const seek = page.cursor !== undefined ? decodeSeek(page.cursor) : null;
    const rows = await db.workflow.findMany({
      where: {
        ...(await visibleWorkflowsWhere(filter)),
        ...NOT_ARCHIVED,
        ...(page.folderId !== undefined ? { folderId: page.folderId } : {}),
        ...(seek ? seekTimeDesc(seek) : {}),
      },
      include: WITH_LIVE_VERSION,
      // The tuple the cursor is built from, and the shape of the
      // (workflowType, createdAt desc, id) index.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: page.limit + 1,
    });

    const hasMore = rows.length > page.limit;
    const items = (hasMore ? rows.slice(0, page.limit) : rows).map(toWorkflowRecord);
    const last = hasMore ? rows[page.limit - 1] : undefined;
    return last
      ? { items, nextCursor: encodeSeek([String(last.createdAt.getTime()), last.id]) }
      : { items };
  }

  /**
   * Workflows awaiting review, latest submission first: read from the versions that wait, whose
   * last write was their submission.
   *
   * Keyset-paged on the row's own key via Prisma's `cursor`, not on the timestamp: two submitted in
   * the same millisecond are ordinary (a batch, a script), and a `lt` would drop one of them.
   */
  async listPendingWorkflows(filter: XyneFilter, params: CursorPage): Promise<Paged<PendingWorkflowRecord>> {
    const [afterWorkflow, afterVersion] = (params.cursor !== undefined && decodeSeek(params.cursor)) || [];
    const rows = await db.workflowVersion.findMany({
      where: {
        workspaceId: filter.workspaceId,
        status: VersionStatus.PENDING_APPROVAL,
        workflow: { AND: [await visibleWorkflowsWhere(filter), NOT_ARCHIVED] },
      },
      include: { workflow: { include: WITH_LIVE_VERSION } },
      // `workflowId` breaks ties, which is what makes the cursor stable.
      orderBy: [{ updatedAt: 'desc' }, { workflowId: 'desc' }],
      ...(afterWorkflow !== undefined
        ? { cursor: { workflowId_version: { workflowId: afterWorkflow, version: Number(afterVersion) } }, skip: 1 }
        : {}),
      // One extra row answers "is there another page?" without a second count.
      take: params.limit + 1,
    });

    const hasMore = rows.length > params.limit;
    const page = hasMore ? rows.slice(0, params.limit) : rows;
    const items = page.map(({ workflow, ...version }) => ({ ...toWorkflowRecord(workflow), editable: toVersionRecord(version) }));
    const last = page.at(-1);
    return hasMore && last ? { items, nextCursor: encodeSeek([last.workflowId, String(last.version)]) } : { items };
  }

  /**
   * Runs of one workflow created in `[since, until)`, newest first, each with its step trail
   * (name, status, executor type), handed to `onPage` a page at a time for the Analytics tab.
   *
   * Step `data` (~0.1 MB a run) is never selected, so one page of small rows is all that is held.
   * Runs page by keyset on the (workflowId, createdAt, id) index; a page's steps are one `IN` read.
   */
  async scanConversationFacts(
    filter: XyneFilter,
    params: { workflowId: string; since: Date; until: Date; pageSize: number },
    onPage: (page: ConversationFact[]) => void,
  ): Promise<{ truncated: boolean }> {
    let after: { createdAt: Date; id: string } | undefined;
    const visibleWorkflows = await visibleWorkflowsWhere(filter);
    for (;;) {
      const runs = await db.workflowExecution.findMany({
        where: {
          ...WORKFLOWS_SCOPE,
          workflowId: params.workflowId,
          workflow: visibleWorkflows,
          // `lte` repeats the cursor as a plain range so the index scan starts at it; the OR below only settles ties.
          createdAt: { gte: params.since, lt: params.until, ...(after ? { lte: after.createdAt } : {}) },
          ...(after
            ? {
                OR: [
                  { createdAt: { lt: after.createdAt } },
                  { createdAt: after.createdAt, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        select: { id: true, status: true, createdAt: true, updatedAt: true },
        // The index's own order (createdAt DESC, id ASC), so a page is read straight off it and stops at the limit.
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        // One row past the page says whether there is more, without a count.
        take: params.pageSize + 1,
      });
      const more = runs.length > params.pageSize;
      const page = more ? runs.slice(0, params.pageSize) : runs;
      if (page.length === 0) return { truncated: false };

      const steps = await db.workflowStep.findMany({
        where: { workflowExecutionId: { in: page.map((run) => run.id) }, stepExecutorType: { not: 'conditional' } },
        select: {
          workflowExecutionId: true,
          stepName: true,
          status: true,
          stepExecutorType: true,
          createdAt: true,
          updatedAt: true,
        },
        // The analysis takes the first parked step as where a run stands, so the trail must be in run order.
        orderBy: { createdAt: 'asc' },
      });
      const trails = new Map<string, ConversationFact['steps'][number][]>();
      for (const step of steps) {
        if (!step.stepName || !step.status) continue;
        const trail = trails.get(step.workflowExecutionId) ?? [];
        trail.push({
          stepName: step.stepName.slice(step.stepName.lastIndexOf('/') + 1),
          status: step.status,
          executorType: step.stepExecutorType,
          createdAt: step.createdAt,
          updatedAt: step.updatedAt,
        });
        trails.set(step.workflowExecutionId, trail);
      }
      onPage(
        page.map((run) => ({
          id: run.id,
          status: run.status,
          createdAt: run.createdAt,
          updatedAt: run.updatedAt,
          steps: trails.get(run.id) ?? [],
        })),
      );

      const last = page[page.length - 1];
      if (!more || !last) return { truncated: false };
      after = { createdAt: last.createdAt, id: last.id };
    }
  }

  /**
   * Every visible run parked on a gate — the ONE pass `listPendingApprovals`,
   * `countPendingApprovals` and `pendingApprovalFacets` share, so they cannot
   * disagree about what "pending" means.
   *
   * One query, joined; never a loop of them. The filters that survive in SQL are
   * applied here; the rest cannot be, because `metadata` is a JSON **string**
   * column, so a workflow's name and tags are only knowable once parsed. Those
   * are filtered by the caller on this result — which is sound because the set is
   * bounded by design: a run sits here only while a person has not yet looked at
   * it.
   */
  private async pendingApprovalRows(
    filter: XyneFilter,
    workflowIds?: readonly string[],
  ): Promise<PendingApprovalRow[]> {
    const scope = await approvalInboxScope(filter);
    const executions = await db.workflowExecution.findMany({
      where: pendingApprovalWhere(scope.workflows, workflowIds),
      select: {
        id: true,
        workflowId: true,
        createdAt: true,
        workflow: { select: { metadata: true, isPublic: true } },
        workflowExecutionState: { select: { workflowVersion: true } },
        workflowSteps: {
          where: APPROVER_GATE_STEPS,
          select: { stepName: true, status: true, stepExecutorType: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    const gated = executions.flatMap((execution) => {
      const gate = pickGate(execution.workflowSteps);
      // A run can report EXTERNAL_WAIT a moment before its step row lands. It is
      // not yet a reviewable gate, so it is not yet in the queue.
      if (!gate?.stepName) return [];
      return scope.keep(execution.workflowId, execution.workflow?.isPublic ?? false, gate.stepName)
        ? [{ execution, stepName: gate.stepName }]
        : [];
    });

    // Titles as the version each run is on names them; one read and parse per version, not per run.
    const versionKey = (workflowId: string, version: number | null | undefined) => `${workflowId}:${String(version)}`;
    const onVersions = new Map(
      gated.flatMap(({ execution: { workflowId, workflowExecutionState } }) => {
        const version = workflowExecutionState?.workflowVersion;
        return version == null ? [] : [[versionKey(workflowId, version), { workflowId, version }] as const];
      }),
    );
    const configRows = await db.workflowVersion.findMany({
      where: { workspaceId: filter.workspaceId, OR: [...onVersions.values()] },
      select: { workflowId: true, version: true, config: true },
    });
    const parsedConfigs = new Map(
      configRows.map((row) => [versionKey(row.workflowId, row.version), parseConfigOrNull(row.config)] as const),
    );

    const rows: PendingApprovalRow[] = [];
    for (const { execution, stepName } of gated) {
      const metadata = execution.workflow?.metadata ?? null;
      const displayName = leafStepId(stepName);
      const parsed = parsedConfigs.get(versionKey(execution.workflowId, execution.workflowExecutionState?.workflowVersion));
      const title = parsed ? findStepTitle(parsed, displayName) : null;
      const workflowName = readNameFromMetadata(metadata);
      const tags = readTagsFromMetadata(metadata);

      rows.push({
        id: execution.id,
        workflowId: execution.workflowId,
        ...(workflowName !== null ? { workflowName } : {}),
        pausedStepName: title ?? displayName,
        pausedNodePath: stepName,
        createdAt: execution.createdAt,
        ...(tags !== null ? { tags } : {}),
      });
    }
    return rows;
  }

  async listPendingApprovals(
    filter: XyneFilter,
    params: PendingApprovalQuery,
  ): Promise<Paged<PendingApprovalRow>> {
    let rows = await this.pendingApprovalRows(filter, params.workflowIds);

    if (params.stages && params.stages.length > 0) {
      const wanted = new Set(params.stages);
      rows = rows.filter((row) => wanted.has(row.pausedStepName));
    }
    if (params.tags && params.tags.length > 0) {
      const wanted = new Set(params.tags);
      rows = rows.filter((row) => (row.tags ?? []).some((tag) => wanted.has(tag)));
    }
    if (params.search) {
      const needle = params.search.trim().toLowerCase();
      rows = rows.filter(
        (row) =>
          row.id.toLowerCase().includes(needle) ||
          (row.workflowName ?? row.workflowId).toLowerCase().includes(needle) ||
          row.pausedStepName.toLowerCase().includes(needle),
      );
    }

    // The pass builds newest-first; oldest-first reverses it, and the seek has to
    // follow or it runs the wrong way and returns the page already read.
    const oldestFirst = params.sort === 'oldest';
    if (oldestFirst) rows.reverse();

    const seek = params.cursor !== undefined ? decodeSeek(params.cursor) : null;
    if (seek) {
      const at = Number(seek[0]);
      const id = seek[1] ?? '';
      rows = rows.filter((row) => {
        const t = row.createdAt.getTime();
        return oldestFirst ? t > at || (t === at && row.id > id) : t < at || (t === at && row.id < id);
      });
    }

    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;
    const last = hasMore ? items[items.length - 1] : undefined;
    return last
      ? { items, nextCursor: encodeSeek([String(last.createdAt.getTime()), last.id]) }
      : { items };
  }

  /** The sidebar badge wants a number, so this is its own statement, not a page. */
  async countPendingApprovals(filter: XyneFilter): Promise<number> {
    const scope = await approvalInboxScope(filter);
    // A step approver's runs are counted per step, which SQL here cannot say; the pass can.
    if (scope.byApproverOnly) return (await this.pendingApprovalRows(filter)).length;
    return db.workflowExecution.count({ where: pendingApprovalWhere(scope.workflows) });
  }

  /** Describes the WHOLE visible set, which is why it is not derived from a page. */
  async pendingApprovalFacets(filter: XyneFilter): Promise<PendingApprovalFacets> {
    const rows = await this.pendingApprovalRows(filter);
    const workflows = new Map<string, { workflowId: string; name: string; count: number }>();
    const stages = new Map<string, number>();
    const tags = new Set<string>();

    for (const row of rows) {
      const entry = workflows.get(row.workflowId) ?? {
        workflowId: row.workflowId,
        name: row.workflowName ?? row.workflowId,
        count: 0,
      };
      entry.count++;
      workflows.set(row.workflowId, entry);
      stages.set(row.pausedStepName, (stages.get(row.pausedStepName) ?? 0) + 1);
      for (const tag of row.tags ?? []) tags.add(tag);
    }

    return {
      workflows: [...workflows.values()].sort((a, b) => b.count - a.count),
      stages: [...stages].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      tags: [...tags].sort(),
    };
  }

  /**
   * The "Last run" column — not implemented yet, so nothing is claimed. An
   * absent entry renders as "Never run", which is wrong but honest; a made-up
   * timestamp would be neither.
   *
   * TODO: implement it. What it needs, so none of this is worked out twice:
   * `DISTINCT ON (e."workflowId") … ORDER BY e."workflowId", e."createdAt" DESC`
   * in raw SQL — Prisma's own `distinct` de-duplicates in the client, so asking
   * it for one row per workflow reads every execution in the workspace first.
   * That shape matches the `(workflowId, createdAt desc, id)` index the
   * executions table already carries. Raw means no middleware, so the tenant key
   * and `workflowType` belong in the predicate explicitly, on BOTH sides of the
   * join — and the join has to name schemas (`"workflow"."workflow_executions"`,
   * `"public"."workflows"`), which is the part to re-check before it runs
   * anywhere those two tables do not live where it expects.
   */
  lastRunByWorkflow(
    _filter: XyneFilter,
    _params: { folderId?: string; workflowIds?: readonly string[] },
  ): Promise<Record<string, LastRun>> {
    return Promise.resolve({});
  }

  /**
   * Grouped in the query rather than by listing workflows and counting in JS — the
   * UI calls this to label every folder, so the naive version is an unbounded read.
   */
  async countWorkflowsByFolder(
    filter: XyneFilter,
  ): Promise<{ total: number; byFolder: Record<string, { total: number; active: number }> }> {
    const grouped = await db.workflow.groupBy({
      by: ['folderId', 'status'],
      where: { ...(await visibleWorkflowsWhere(filter)), ...NOT_ARCHIVED },
      _count: { _all: true },
    });

    const byFolder: Record<string, { total: number; active: number }> = {};
    let total = 0;

    for (const g of grouped) {
      const key = g.folderId ?? DEFAULT_FOLDER_ID;
      const count = g._count._all;
      const bucket = (byFolder[key] ??= { total: 0, active: 0 });
      bucket.total += count;
      if (g.status === 'ACTIVE') bucket.active += count;
      total += count;
    }

    return { total, byFolder };
  }

  /**
   * SYSTEM event routing, not user authorization — the SDK's own wording. A dispatched
   * event has no caller, so this must not be reduced to anyone's workspace by the
   * ambient scope; hence `runAsSystem`. The event's origin workspace arrives in
   * `eventScope` (from `DispatchEventInput.metadata`) and is applied explicitly.
   */
  async findActiveWorkflows(
    eventType: string,
    eventScope: Record<string, unknown>,
  ): Promise<WorkflowRecord[]> {
    return findActiveWorkflowsQuery(eventType, eventScope);
  }

  /**
   * Every ACTIVE SDK workflow across all workspaces. Not part of the SDK interface —
   * the worker's cold-start cron recovery needs it to re-register schedules after a
   * restart, which is inherently cross-tenant.
   */
  async listAllActiveWorkflows(): Promise<WorkflowRecord[]> {
    // One workspace at a time, each read inside that workspace's scope.
    return await listAllActiveWorkflowsData();
  }

  async createWorkflow(data: {
    id?: string;
    status: string;
    config: string;
    metadata: string;
    eventType: string;
    summary?: string | null;
    folderId: string;
    attributes?: ResourceAttributes<'workflow'>;
  }): Promise<string> {
    const workspaceId = requireWorkspaceId(data.attributes, 'createWorkflow');
    const row = await createWorkflowWithOwnerTx(workspaceId, attrsOf(data.attributes)?.createdByUserId, {
        ...(data.id ? { id: data.id } : {}),
        workflowType: WORKFLOWS_TYPE,
        status: data.status,
        metadata: data.metadata,
        eventType: triggerTypeToEventType(data.eventType),
        summary: data.summary ?? null,
        folderId: data.folderId,
        workflowName: readNameFromMetadata(data.metadata),
    }, data.config, collectStepAssignees(data.config));
    return row.id;
  }

  async updateWorkflow(
    id: string,
    data: {
      status?: string;
      config?: string;
      withdrawn?: WorkflowVersionEvent;
      metadata?: string;
      eventType?: string;
      summary?: string | null;
      folderId?: string;
    },
  ): Promise<void> {
    const patch: Prisma.WorkflowUpdateManyMutationInput = {};
    if (data.status !== undefined) patch.status = data.status;
    // Same enum constraint and fallback as createWorkflow — see the note there.
    if (data.eventType !== undefined) patch.eventType = triggerTypeToEventType(data.eventType);
    if (data.summary !== undefined) patch.summary = data.summary;
    if (data.folderId !== undefined) patch.folderId = data.folderId;
    if (data.metadata !== undefined) {
      patch.metadata = data.metadata;
      patch.workflowName = readNameFromMetadata(data.metadata);
    }

    // updateMany, not update: it lets the WORKFLOWS_SCOPE narrowing ride along, so an id
    // belonging to an automation can never be mutated through this adapter.
    if (data.config !== undefined) {
      const draft = { config: data.config, ...(data.withdrawn ? { withdrawn: data.withdrawn } : {}) };
      await saveDraftVersionTx(id, WORKFLOWS_SCOPE, patch, draft, collectStepAssignees(data.config));
      return;
    }
    await db.workflow.updateMany({ where: { id, ...WORKFLOWS_SCOPE }, data: patch });
  }

  // ── Versions ───────────────────────────────────────────────────────────────

  async listVersions(workflowId: string, page: CursorPage): Promise<Paged<WorkflowVersionSummary>> {
    const before = page.cursor !== undefined ? Number(decodeSeek(page.cursor)?.[0]) : undefined;
    // A cursor that names no version is a caller's mistake: page one again would hide it.
    if (before !== undefined && !Number.isInteger(before)) return { items: [] };
    const rows = await db.workflowVersion.findMany({
      where: { workflowId, ...(before !== undefined ? { version: { lt: before } } : {}) },
      select: VERSION_WITHOUT_CONFIG,
      orderBy: { version: 'desc' },
      take: page.limit + 1,
    });

    const hasMore = rows.length > page.limit;
    const items = (hasMore ? rows.slice(0, page.limit) : rows).map(toVersionSummary);
    const last = hasMore ? items.at(-1) : undefined;
    return last ? { items, nextCursor: encodeSeek([String(last.version)]) } : { items };
  }

  async getVersion(workflowId: string, version: number): Promise<WorkflowVersionRecord | null> {
    const row = await db.workflowVersion.findUnique({ where: { workflowId_version: { workflowId, version } } });
    return row ? toVersionRecord(row) : null;
  }

  async setVersionStatus(
    workflowId: string,
    version: number,
    revision: number,
    change: Parameters<PersistenceAdapter<XyneFilter>['setVersionStatus']>[3],
  ): Promise<boolean> {
    return setVersionStatusTx(workflowId, WORKFLOWS_SCOPE, version, revision, change);
  }

  async publishVersion(
    workflowId: string,
    version: number,
    revision: number,
    { eventType, status, ...change }: Parameters<PersistenceAdapter<XyneFilter>['publishVersion']>[3],
  ): Promise<boolean> {
    const patch = { eventType: triggerTypeToEventType(eventType), ...(status !== undefined ? { status } : {}) };
    return publishVersionTx(workflowId, WORKFLOWS_SCOPE, version, revision, { ...change, patch }, collectStepAssignees);
  }

  // ── Folders ────────────────────────────────────────────────────────────────

  async getFolder(id: string): Promise<FolderRecord | null> {
    const row = await db.workflowFolder.findUnique({ where: { id } });
    return row ? toFolderRecord(row) : null;
  }

  async listFolders(filter: XyneFilter, page: CursorPage): Promise<Paged<FolderRecord>> {
    const seek = page.cursor !== undefined ? decodeSeek(page.cursor) : null;
    const [name, id] = seek ?? [];
    const visible = await visibleFoldersWhere(filter);
    const rows = await db.workflowFolder.findMany({
      where: {
        AND: [
          visible,
          ...(name !== undefined && id !== undefined
            ? [{ OR: [{ name: { gt: name } }, { AND: [{ name }, { id: { gt: id } }] }] }]
            : []),
        ],
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: page.limit + 1,
    });

    const hasMore = rows.length > page.limit;
    const items = (hasMore ? rows.slice(0, page.limit) : rows).map(toFolderRecord);
    const last = hasMore ? rows[page.limit - 1] : undefined;
    return last ? { items, nextCursor: encodeSeek([last.name, last.id]) } : { items };
  }

  /**
   * Every folder of the caller's workspace, for the reparent cycle check. A plain query: the
   * folders ACL is the workspace, and a folder tree never leaves its workspace, so the check sees
   * the whole tree. These rows must never be returned to a caller.
   */
  async listAllFolders(): Promise<FolderRecord[]> {
    const rows = await db.workflowFolder.findMany();
    return rows.map(toFolderRecord);
  }

  /**
   * SYSTEM integrity read — deletion is blocked while a folder holds ANY workflow,
   * including ones the caller cannot see. Counting only visible rows would let a
   * caller delete a folder out from under someone else's workflows.
   */
  async countWorkflowsInFolder(folderId: string): Promise<number> {
    return countWorkflowsInFolderQuery(folderId);
  }

  async createFolder(data: {
    id?: string;
    name: string;
    metadata: string;
    parentId?: string | null;
    attributes?: ResourceAttributes<'folder'>;
  }): Promise<string> {
    const workspaceId = requireWorkspaceId(data.attributes, 'createFolder');
    const now = new Date();
    const row = await createFolderWithOwnerTx(workspaceId, attrsOf(data.attributes)?.createdByUserId, {
      ...(data.id ? { id: data.id } : {}),
      name: data.name,
      metadata: data.metadata,
      parentId: data.parentId ?? null,
      createdAt: now,
      updatedAt: now,
    });
    return row.id;
  }

  async updateFolder(id: string, data: { name?: string; parentId?: string | null }): Promise<void> {
    // `updatedAt` is not managed by Prisma here (no @updatedAt), so every write sets it.
    const patch: Prisma.WorkflowFolderUpdateManyMutationInput = { updatedAt: new Date() };
    if (data.name !== undefined) patch.name = data.name;
    if (data.parentId !== undefined) patch.parentId = data.parentId;
    await db.workflowFolder.updateMany({ where: { id }, data: patch });
  }

  async deleteFolder(id: string): Promise<void> {
    await db.workflowFolder.deleteMany({ where: { id } });
    await deleteGrantsFor(WorkflowResourceType.Folder, id);
  }

  // ── Templates ──────────────────────────────────────────────────────────────

  async getTemplate(id: string): Promise<(TemplateRecord & Pick<TemplateData, 'config'>) | null> {
    const row = await db.workflowTemplate.findUnique({ where: { id } });
    return row && { ...toTemplateRecord(row), config: JSON.parse(row.config) as WorkflowConfig };
  }

  async listTemplates({ workspaceId }: XyneFilter): Promise<TemplateRecord[]> {
    const rows = await db.workflowTemplate.findMany({
      where: { workspaceId },
      orderBy: { updatedAt: 'desc' },
      select: TEMPLATE_WITHOUT_CONFIG,
    });
    return rows.map(toTemplateRecord);
  }

  async createTemplate({ attributes, ...data }: TemplateData & { attributes?: ResourceAttributes<'template'> }): Promise<string> {
    const workspaceId = requireWorkspaceId(attributes, 'createTemplate');
    const createdBy = attributes?.createdByUserId;
    if (!createdBy) throw new Error('workflows persistence: createTemplate called without attributes.createdByUserId');
    const now = new Date();
    const { id } = await db.workflowTemplate.create({
      data: {
        ...templateRow(data),
        id: randomUUID(),
        workspaceId,
        createdBy,
        createdAt: now,
        updatedAt: now,
      },
    });
    return id;
  }

  async updateTemplate(id: string, data: TemplateData): Promise<void> {
    await db.workflowTemplate.updateMany({ where: { id }, data: { ...templateRow(data), updatedAt: new Date() } });
  }

  async deleteTemplate(id: string): Promise<void> {
    await db.workflowTemplate.deleteMany({ where: { id } });
  }

  // ── Execution lifecycle ────────────────────────────────────────────────────

  /**
   * `workspaceId` comes from `attributes` — the owning workflow's tenant, threaded by the
   * SDK from `context.workflow.attributes` (>= 3.2.34). The tenant stamper would also
   * fill it from the ambient context, but taking it from the framework's own scope
   * carrier means there is exactly one answer to "which tenant is this run", rather than
   * two mechanisms that can disagree.
   *
   * The same applies to `persistState` and `upsertStep` below.
   */
  async createExecution(data: {
    workflowId: string;
    status: string;
    context: string;
    sourceExecutionId?: string;
    fireAt?: Date;
    origin?: ExecutionOrigin;
    workflowVersion?: number | null;
    testConfig?: string;
    attributes: ResourceAttributes<'workflow'>;
  }): Promise<string> {
    const workspaceId = requireWorkspaceId(data.attributes, 'createExecution');
    const row = await createExecutionTx(workspaceId, { ...data, context: await sealRunJson(data.context, workspaceId) });

    return row.id;
  }

  async updateExecutionStatus(executionId: string, status: string, reason?: string): Promise<void> {
    const updated = await db.workflowExecution.updateMany({
      where: { id: executionId, ...WORKFLOWS_SCOPE },
      data: { status },
    });
    if (reason === undefined || updated.count === 0) return;
    await db.workflowExecutionState.updateMany({
      where: { workflowExecutionId: executionId },
      data: { endReason: reason },
    });
  }

  /** The person who started a run; none for a webhook, a schedule or an event. */
  async startedBy(executionId: string): Promise<string | undefined> {
    const entries = await this.listAuditEntries(executionId);
    return entries.find(({ kind }) => kind === 'run_started')?.actor?.userId;
  }

  /** Whether a run's own step of this type posted the message. */
  async postedMessage(executionId: string, stepType: string, messageId: string): Promise<boolean> {
    return (await this.getStepRows(executionId)).some(({ data }) => {
      const step = JSON.parse(data ?? '{}') as { type?: string; output?: { messageId?: string } };
      return step.type === stepType && step.output?.messageId === messageId;
    });
  }

  async findFailedStep(executionId: string): Promise<FailedStep | undefined> {
    const isTopLevel = (stepName: string): boolean => leafStepId(stepName) === stepName;
    const step = (await this.getStepRows(executionId)).filter(
      ({ status, stepName }) => status === ExecutionStatus.FAILED && isTopLevel(stepName),
    ).at(-1);
    if (!step) return undefined;
    const error = step.data ? (JSON.parse(step.data) as { error?: string }).error : undefined;
    return { stepName: step.stepName, error };
  }

  /**
   * One execution, by id, under the caller's scope: in a request, the WorkflowExecution ACL (runs
   * of the caller's workspace's workflows; a guest only those they can reach); in the worker, the
   * run's own workspace, which the job opened.
   */
  async getExecution(executionId: string): Promise<ExecutionRecord | null> {
    const row = await db.workflowExecution.findUnique({
      where: { id: executionId, ...WORKFLOWS_SCOPE },
      include: {
        workflow: { select: { metadata: true } },
        workflowExecutionState: { select: { fireAt: true, origin: true, endReason: true, workflowVersion: true, testConfig: true } },
      },
    });
    if (!row) return null;
    return toExecutionRecord(row, row.workflow?.metadata ?? null, row.workflowExecutionState);
  }

  /**
   * Executions inherit their workflow's visibility, so the filter is applied through
   * the relation rather than by materialising a list of visible workflow ids — that
   * keeps it one indexed query and does not defeat pagination.
   */
  async listExecutions(
    filter: XyneFilter,
    params: {
      workflowId?: string;
      status?: string;
      limit?: number;
      cursor?: string;
      folderId?: string;
      sourceExecutionId?: string;
    },
  ): Promise<{ items: ExecutionRecord[]; nextCursor?: string }> {
    const { limit } = params;
    const rows = await db.workflowExecution.findMany({
      where: {
        ...WORKFLOWS_SCOPE,
        workflow: {
          ...(await visibleWorkflowsWhere(filter)),
          ...(params.folderId !== undefined ? { folderId: params.folderId } : {}),
        },
        ...(params.workflowId !== undefined ? { workflowId: params.workflowId } : {}),
        ...(params.status !== undefined ? { status: params.status } : {}),
        // A rerun is stored as a child of the run it reran (createExecutionTx).
        ...(params.sourceExecutionId !== undefined
          ? { parentWorkflowExecutionId: params.sourceExecutionId, tag: 'rerun' }
          : {}),
        ...(params.cursor !== undefined ? { createdAt: { lt: decodeCursor(params.cursor) } } : {}),
      },
      include: {
        workflow: { select: { metadata: true } },
        workflowExecutionState: { select: { fireAt: true, origin: true, endReason: true, workflowVersion: true } },
      },
      orderBy: { createdAt: 'desc' },
      // One extra row is the cheapest way to answer "is there another page?".
      ...(limit !== undefined ? { take: limit + 1 } : {}),
    });

    const hasMore = limit !== undefined && rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items = page.map((r) =>
      toExecutionRecord(r, r.workflow?.metadata ?? null, r.workflowExecutionState),
    );
    const last = page[page.length - 1];

    return hasMore && last
      ? { items, nextCursor: encodeCursor(last.createdAt) }
      : { items };
  }

  // ── Execution state ────────────────────────────────────────────────────────

  async getExecutionState(executionId: string): Promise<ExecutionStateRecord | null> {
    const row = await db.workflowExecutionState.findUnique({
      where: { workflowExecutionId: executionId },
      select: { context: true, currentStepIndex: true, pausePath: true, pauseType: true },
    });
    if (!row) return null;
    return {
      context: row.context,
      currentStepIndex: row.currentStepIndex,
      pausePath: row.pausePath,
      ...(row.pauseType ? { pauseType: row.pauseType as ExecutionPauseType } : {}),
    };
  }

  async persistState(
    executionId: string,
    data: {
      context: string;
      currentStepIndex?: number;
      pausePath?: string;
      pauseType?: ExecutionPauseType;
      attributes: ResourceAttributes<'workflow'>;
      /** Given once, when a scheduled run starts; absent leaves the stored one. */
      workflowVersion?: number;
    },
  ): Promise<void> {
    const workspaceId = requireWorkspaceId(data.attributes, 'persistState');
    const shared = {
      context: await sealRunJson(data.context, workspaceId),
      pausePath: data.pausePath ?? null,
      pauseType: data.pauseType ?? null,
      ...(data.currentStepIndex !== undefined ? { currentStepIndex: data.currentStepIndex } : {}),
      ...(data.workflowVersion !== undefined ? { workflowVersion: data.workflowVersion } : {}),
    };
    await db.workflowExecutionState.upsert({
      where: { workflowExecutionId: executionId },
      create: {
        workflowExecutionId: executionId,
        workspaceId,
        ...shared,
      },
      update: shared,
    });
  }

  // ── Step records ───────────────────────────────────────────────────────────

  /**
   * `stepName` is a NODE-PATH (`parallel_x:swot#0/approve`), not a flat step id — that
   * is what lets two PARALLEL branches park independently and resume by address. The
   * upsert target is `workflow_steps`' pre-existing `@@unique([workflowExecutionId,
   * stepName])`, which happens to be exactly the SDK's composite key.
   */
  async upsertStep(
    executionId: string,
    stepName: string,
    data: {
      status: string;
      executorType: string;
      data?: string;
      attributes: ResourceAttributes<'workflow'>;
      category?: GateCategory;
    },
  ): Promise<void> {
    const workspaceId = requireWorkspaceId(data.attributes, 'upsertStep');
    const shared = {
      status: data.status,
      stepExecutorType: data.executorType,
      data: (await sealRunJson(data.data, workspaceId)) ?? null,
      ...(data.category !== undefined ? { stepSubType: data.category } : {}),
    };
    await db.workflowStep.upsert({
      where: { workflowExecutionId_stepName: { workflowExecutionId: executionId, stepName } },
      create: {
        workflowExecutionId: executionId,
        workspaceId,
        stepName,
        ...shared,
      },
      update: shared,
    });
  }

  async getStepRows(executionId: string): Promise<StepRecord[]> {
    const rows = await db.workflowStep.findMany({
      where: { workflowExecutionId: executionId },
      select: { stepName: true, status: true, stepExecutorType: true, data: true, stepSubType: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toStepRecord);
  }

  /** Parked rows only (control markers included); the SDK reads these on every pass and resume. */
  async getOpenGateRows(executionId: string): Promise<StepRecord[]> {
    const rows = await db.workflowStep.findMany({
      where: { workflowExecutionId: executionId, status: { in: [...PARKED_STEP_STATUSES] } },
      select: { stepName: true, status: true, stepExecutorType: true, data: true, stepSubType: true },
    });
    return rows.map(toStepRecord);
  }

  async getStep(executionId: string, stepName: string): Promise<StepRecord | null> {
    const row = await db.workflowStep.findUnique({
      where: { workflowExecutionId_stepName: { workflowExecutionId: executionId, stepName } },
      select: { stepName: true, status: true, stepExecutorType: true, data: true, stepSubType: true },
    });
    return row ? toStepRecord(row) : null;
  }

  /**
   * Atomic by contract. The terminal-status guard lives in the WHERE clause so a
   * concurrent pass cannot resurrect a finished run: either the conditional update
   * matches a live row, or it matched nothing and we distinguish "already terminal"
   * from "never existed" with a follow-up read.
   *
   * `error` is intentionally not persisted to a column. The SDK's own error channel is
   * `__meta.error` inside the execution context, which `persistState` has already
   * written; duplicating it here would give two sources of truth that can disagree.
   */
  async markFailed(
    executionId: string,
    _error: string,
  ): Promise<'marked' | 'skipped-terminal' | 'not-found'> {
    const { count } = await db.workflowExecution.updateMany({
      where: {
        id: executionId,
        ...WORKFLOWS_SCOPE,
        status: { notIn: [...TERMINAL_EXECUTION_STATUSES] },
      },
      data: { status: 'FAILED' },
    });
    if (count > 0) return 'marked';

    const exists = await db.workflowExecution.findFirst({
      where: { id: executionId, ...WORKFLOWS_SCOPE },
      select: { id: true },
    });
    return exists ? 'skipped-terminal' : 'not-found';
  }

  // ── Credentials ────────────────────────────────────────────────────────────

  async listCredentials(filter: XyneFilter, page: CursorPage): Promise<Paged<CredentialListItem>> {
    const seek = page.cursor !== undefined ? decodeSeek(page.cursor) : null;
    const after = seek?.[0];
    const rows = await db.workflowCredential.findMany({
      where: {
        ...(await visibleCredentialsWhere(filter)),
        ...(after !== undefined ? { name: { gt: after } } : {}),
      },
      select: CREDENTIAL_SUMMARY_SELECT,
      orderBy: { name: 'asc' },
      take: page.limit + 1,
    });

    const hasMore = rows.length > page.limit;
    const items = (hasMore ? rows.slice(0, page.limit) : rows).map((row) => ({
      summary: toCredentialSummary(row),
      attributes: credentialAttrs(row),
    }));
    const last = hasMore ? rows[page.limit - 1] : undefined;
    return last ? { items, nextCursor: encodeSeek([last.name]) } : { items };
  }

  async getCredentialByName(filter: XyneFilter, name: string): Promise<CredentialListItem | null> {
    const row = await db.workflowCredential.findFirst({
      where: { workspaceId: filter.workspaceId, name },
      select: CREDENTIAL_SUMMARY_SELECT,
    });
    return row ? { summary: toCredentialSummary(row), attributes: credentialAttrs(row) } : null;
  }

  async createCredential(
    attributes: ResourceAttributes<'credential'>,
    input: CreateCredentialInput,
  ): Promise<CredentialSummary> {
    const workspaceId = requireWorkspaceId(attributes, 'createCredential');
    const values = validateCredentialValues(input.authType, input.values);

    const existing = await db.workflowCredential.findUnique({
      where: { workspaceId_name: { workspaceId, name: input.name } },
      select: { name: true },
    });
    if (existing) {
      throw new Error(`Credential "${input.name}" already exists`);
    }

    // No list: no workflow may use it until one is set. No hosts either: its secret goes nowhere
    // until someone who can manage it names them (PUT /workflows-v2/credentials/:name/hosts).
    const allowed = await workspaceWorkflowIds(workspaceId, input.allowedWorkflowIds ?? []);
    const now = new Date();
    const row = await createCredentialWithOwnerTx(
      workspaceId,
      attrsOf(attributes)?.createdByUserId,
      {
        name: input.name,
        credType: input.credType,
        authType: input.authType,
        data: await credentialDataToStore(input.authType, values, workspaceId, [], 'all'),
        status: CREDENTIAL_ACTIVE,
        createdAt: now,
        updatedAt: now,
      },
      allowed
    );
    const created = await db.workflowCredential.findUnique({
      where: { id: row.id },
      select: CREDENTIAL_SUMMARY_SELECT,
    });
    if (!created) throw new Error(`Credential "${input.name}" was not found after it was created`);
    return toCredentialSummary(created);
  }

  /**
   * Replace the workflows allowed to use a credential: only these from now on, and none when the
   * list is empty (resolveCredential enforces it). The router has checked credential:manage and
   * that the caller can read each added workflow; this keeps the list inside the workspace.
   */
  async updateCredentialAccess(
    attributes: ResourceAttributes<'credential'>,
    name: string,
    workflowIds: readonly string[],
  ): Promise<CredentialSummary | null> {
    const workspaceId = requireWorkspaceId(attributes, 'updateCredentialAccess');
    const existing = await db.workflowCredential.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { id: true },
    });
    if (!existing) return null;
    const allowed = await workspaceWorkflowIds(workspaceId, workflowIds);
    await replaceCredentialAccessTx(workspaceId, existing.id, allowed);
    const row = await db.workflowCredential.findUnique({
      where: { id: existing.id },
      select: CREDENTIAL_SUMMARY_SELECT,
    });
    return row ? toCredentialSummary(row) : null;
  }

  async replaceCredentialValues(
    attributes: ResourceAttributes<'credential'>,
    name: string,
    values: AuthSpecificValues,
  ): Promise<CredentialSummary | null> {
    const workspaceId = requireWorkspaceId(attributes, 'replaceCredentialValues');
    const existing = await db.workflowCredential.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { authType: true, allowedHosts: true },
    });
    if (!existing) return null;
    const validated = validateCredentialValues(existing.authType as CredentialAuthType, values);
    const row = await db.workflowCredential.update({
      where: { workspaceId_name: { workspaceId, name } },
      data: {
        // New values keep the hosts the credential already has.
        data: await credentialDataToStore(
          existing.authType as CredentialAuthType,
          validated,
          workspaceId,
          existing.allowedHosts,
          'all'
        ),
        status: CREDENTIAL_ACTIVE,
        updatedAt: new Date(),
      },
      select: CREDENTIAL_SUMMARY_SELECT,
    });
    return toCredentialSummary(row);
  }

  /**
   * Revocation is a status flip, not a delete: steps referencing the credential by name
   * must keep resolving to a row so they fail with "revoked" rather than "not found",
   * and the audit trail survives.
   */
  async revokeCredential(
    attributes: ResourceAttributes<'credential'>,
    name: string,
  ): Promise<CredentialSummary | null> {
    const workspaceId = requireWorkspaceId(attributes, 'revokeCredential');
    const { count } = await db.workflowCredential.updateMany({
      where: { workspaceId, name },
      data: { status: CREDENTIAL_REVOKED, updatedAt: new Date() },
    });
    if (count === 0) return null;
    const row = await db.workflowCredential.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: CREDENTIAL_SUMMARY_SELECT,
    });
    return row ? toCredentialSummary(row) : null;
  }

  /**
   * The only path that reads the stored values. Called by the executor to hand a step its auth,
   * and by the credential-test route. A secret field comes back as ciphertext, never opened here
   * (encryption/sealedCredential.ts); only a row in the old form is decrypted.
   *
   * A running execution passes the workflow identity (whose `attributes` carry the
   * tenant the run acts as); the test route has no execution, so it passes trusted
   * workspace attributes directly. Revoked credentials resolve to null so a step fails
   * closed.
   *
   * It resolves only for a workflow on the credential's allow-list (workflow_credential_access):
   * the step's running workflow, or the workflow whose attributes are passed (activation, webhooks,
   * trigger hooks, builder options; utils.toWorkflowRecord puts its id there). No row, or no
   * workflow to check (a new, unsaved workflow's builder options): null, as for a missing one.
   */
  async resolveCredential(
    workflowOrAttributes: WorkflowContext['workflow'] | ResourceAttributes<'workflow'>,
    name: string,
  ): Promise<ResolvedCredential | null> {
    const workflow =
      workflowOrAttributes && typeof workflowOrAttributes === 'object' && 'attributes' in workflowOrAttributes
        ? (workflowOrAttributes as WorkflowContext['workflow'])
        : undefined;
    const attributes = workflow ? workflow.attributes : workflowOrAttributes;
    const workspaceId = requireWorkspaceId(attributes, 'resolveCredential');
    const workflowId = workflow?.id ?? attrsOf(attributes)?.workflowId;

    const row = await db.workflowCredential.findUnique({
      where: { workspaceId_name: { workspaceId, name } },
      select: { id: true, name: true, credType: true, authType: true, status: true, data: true },
    });
    if (!row || row.status !== CREDENTIAL_ACTIVE) return null;
    if (!(await allowsWorkflow(workspaceId, row.id, workflowId))) return null;

    // A row still in the old form is not limited to hosts: refused while run data is encrypted.
    const values = sendableCredentialValues(row.name, row.authType, row.data);
    const auth = validateCredentialAuth(row.authType as CredentialAuthType, values);
    return { name: row.name, credType: row.credType, status: row.status as CredentialStatus, ...auth };
  }
  // ═════════════════════════════════════════════════════════════════════════════
  // NOT BACKED BY DESIGN — no table exists, and none is planned for the first cut.
  //
  // Unlike the slices above, these are NOT unfinished work. Each is empty for a
  // specific reason recorded below and in PERSISTENCE.md. Adding a table to "fix"
  // one of them undoes a deliberate decision — read the doc first.
  // ═════════════════════════════════════════════════════════════════════════════

  /**
   * DEFERRED — step_events table not created.
   *
   * Safe as a no-op: the executor calls this fire-and-forget with a `.catch()` that
   * only warns, and forwards the same event to the SSE bus on a separate path. Live
   * streaming is therefore unaffected; only *replay* is lost, so a client joining
   * mid-run or reloading sees no prior within-step progress.
   */
  async appendStepEvent(
    _executionId: string,
    _stepName: string,
    _event: { type: string; data: string },
    _attributes: ResourceAttributes<'workflow'>,
  ): Promise<void> {
    return Promise.resolve();
  }

  /** DEFERRED — see {@link appendStepEvent}. Empty history, never an error. */
  async getStepEvents(
    _executionId: string,
    _stepName: string,
    _after?: Date,
  ): Promise<Array<{ id: string; type: string; data: string; createdAt: Date }>> {
    return Promise.resolve([]);
  }

  /**
   * DEFERRED — static_data table not created.
   *
   * THROWS ON PURPOSE, rather than returning undefined. Only two things use static
   * data: `CronTrigger.poll()` — which `DefaultCronTrigger` does not implement, so
   * cron never reaches here — and the DEDUP step, which the SDK's builtin connector
   * registers with no way to exclude it. DEDUP therefore appears in the step
   * picker whether or not we back it. A silent no-op would give authors a DEDUP step
   * that runs and never deduplicates; failing loudly is the lesser harm.
   */
  async getStaticData(_workflowId: string, _key: string): Promise<unknown> {
    return notBacked('getStaticData', 'the DEDUP step is not supported in this deployment');
  }

  /** DEFERRED — see {@link getStaticData}. */
  async setStaticData(_workflowId: string, _key: string, _value: unknown): Promise<void> {
    return notBacked('setStaticData', 'the DEDUP step is not supported in this deployment');
  }

  /** DEFERRED — see {@link getStaticData}. */
  async deleteStaticData(_workflowId: string, _key: string): Promise<void> {
    return notBacked('deleteStaticData', 'the DEDUP step is not supported in this deployment');
  }

  // ── Audit trail ──────────────────────────────────────────────────────────────

  /**
   * Stored under the run's own workspace, resolved from the run (a cron or event start has no
   * session to take it from). A failure throws: the runtime then refuses the action it records.
   */
  async appendAuditEntry(entry: AuditEntry): Promise<void> {
    const workspaceId = await workspaceForExecution(entry.executionId);
    if (!workspaceId) throw new Error(`Execution ${entry.executionId} not found`);
    // An id already stored is left as it is: a retried action writes the same id (the SDK's contract).
    await db.workflowAuditEntry.createMany({
      data: [
        {
          id: entry.id,
          workspaceId,
          executionId: entry.executionId,
          workflowId: entry.workflowId,
          kind: entry.kind,
          at: entry.at,
          actor: entry.actor === null ? null : JSON.stringify(entry.actor),
          data: JSON.stringify(entry.data),
        },
      ],
      skipDuplicates: true,
    });
  }

  /** Oldest first. The runtime has already checked the caller may read the run. */
  async listAuditEntries(executionId: string): Promise<AuditEntry[]> {
    const rows = await db.workflowAuditEntry.findMany({ where: { executionId }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
    return rows.map(toAuditEntry);
  }

  /**
   * Home's approval figures, from the audit trail: one screen_answered entry per answer a person
   * gave (webhook and schedule answers have no actor). A v1 entry has no deadline, so it counts
   * towards time to decide only.
   */
  async getApprovalAnalytics(filter: XyneFilter, params: { since: Date }): Promise<ApprovalAnalyticsResult> {
    const rows = await db.workflowAuditEntry.findMany({
      where: { workspaceId: filter.workspaceId, kind: 'screen_answered', at: { gte: params.since }, actor: { not: null } },
      select: { at: true, data: true },
    });
    let onTime = 0;
    let late = 0;
    let decisions = 0;
    let waitedMs = 0;
    for (const row of rows) {
      const data = JSON.parse(row.data) as ScreenAnsweredData;
      if (data.waitedMs !== null) {
        decisions += 1;
        waitedMs += data.waitedMs;
      }
      if (data.v !== 2) continue;
      if (data.dueAt !== null && row.at > new Date(data.dueAt)) late += 1;
      else onTime += 1;
    }
    return { onTime, late, avgDecisionMs: decisions === 0 ? null : Math.round(waitedMs / decisions), decisions };
  }

  // ── Trigger drafts ───────────────────────────────────────────────────────────
  // A draft is its owner's alone: every read is scoped to the filter's workspace AND user.

  async listTriggerDrafts(filter: XyneFilter, workflowId: string): Promise<TriggerDraftRecord[]> {
    const rows = await db.workflowTriggerDraft.findMany({
      where: { ...ownLiveDrafts(filter), workflowId },
      orderBy: { modifiedAt: 'desc' },
    });
    return rows.map(toTriggerDraftRecord);
  }

  async listMyTriggerDrafts(filter: XyneFilter): Promise<TriggerDraftWithWorkflow[]> {
    const rows = await db.workflowTriggerDraft.findMany({
      where: ownLiveDrafts(filter),
      include: { workflow: { include: WITH_LIVE_VERSION } },
      orderBy: { modifiedAt: 'desc' },
    });
    return rows.map(({ workflow, ...draft }) => ({
      draft: toTriggerDraftRecord(draft),
      workflow: { ...toWorkflowRecord(workflow), config: null },
      workflowName: readNameFromMetadata(workflow.metadata) ?? workflow.id,
    }));
  }

  async getTriggerDraft(filter: XyneFilter, draftId: string): Promise<TriggerDraftRecord | null> {
    const row = await db.workflowTriggerDraft.findFirst({ where: { ...ownLiveDrafts(filter), id: draftId } });
    return row ? toTriggerDraftRecord(row) : null;
  }

  async createTriggerDraft(
    filter: XyneFilter,
    data: { workflowId: string; name: string | null; data: Record<string, unknown>; attributes: ResourceAttributes<'workflow'> },
  ): Promise<string> {
    const now = new Date();
    const row = await db.workflowTriggerDraft.create({
      data: {
        workspaceId: filter.workspaceId,
        userId: filter.userId,
        workflowId: data.workflowId,
        name: data.name,
        data: JSON.stringify(data.data),
        createdAt: now,
        modifiedAt: now,
      },
      select: { id: true },
    });
    return row.id;
  }

  async updateTriggerDraft(draftId: string, patch: { name: string | null; data: Record<string, unknown> }): Promise<void> {
    await db.workflowTriggerDraft.updateMany({
      where: { id: draftId },
      data: { name: patch.name, data: JSON.stringify(patch.data), modifiedAt: new Date() },
    });
  }

  async removeTriggerDraft(draftId: string): Promise<void> {
    await db.workflowTriggerDraft.deleteMany({ where: { id: draftId } });
  }

  /** Of two concurrent takes only one deletes the row (count 1), so one draft starts at most one run. */
  async takeTriggerDraft(filter: XyneFilter, draftId: string): Promise<TriggerDraftRecord | null> {
    const row = await db.workflowTriggerDraft.findFirst({ where: { ...ownLiveDrafts(filter), id: draftId } });
    if (!row) return null;
    const { count } = await db.workflowTriggerDraft.deleteMany({
      where: { id: draftId, workspaceId: filter.workspaceId, userId: filter.userId },
    });
    return count === 1 ? toTriggerDraftRecord(row) : null;
  }

  async restoreTriggerDraft(
    filter: XyneFilter,
    draft: TriggerDraftRecord,
    _attributes: ResourceAttributes<'workflow'>,
  ): Promise<void> {
    await db.workflowTriggerDraft.create({
      data: {
        id: draft.id,
        workspaceId: filter.workspaceId,
        userId: filter.userId,
        workflowId: draft.workflowId,
        name: draft.name ?? null,
        data: JSON.stringify(draft.data),
        createdAt: draft.createdAt,
        modifiedAt: draft.modifiedAt,
      },
    });
  }

  /**
   * UNUSED BY DESIGN — resume_payloads table not created, and not needed.
   *
   * Resume payloads are per-STEP: `resumeInternal` routes them onto the target gate's
   * own step record (`data.resumePayload`), addressed by node-path, which is what lets
   * two PARALLEL branches pause and resume independently. This per-EXECUTION slot is a
   * back-compat fallback the executor itself labels legacy, reached only when a paused
   * execution has ZERO identifiable gate records — impossible on a greenfield install.
   *
   * It throws while {@link getResumePayload} returns null, and that asymmetry is
   * deliberate: see there.
   */
  async persistResumePayload(_executionId: string, _payload: ResumePayload): Promise<void> {
    return notBacked(
      'persistResumePayload',
      'resume payloads ride on the gate step record; this legacy per-execution slot should be unreachable',
    );
  }

  /**
   * UNUSED — but MUST NOT THROW.
   *
   * Unlike its writer, this sits on the routine read path: the executor calls it on
   * every resume pass that has a sole open gate, as a back-compat bridge. Throwing
   * here would break ordinary resumes. Null means "no legacy payload", which is always
   * true for us.
   */
  async getResumePayload(_executionId: string): Promise<ResumePayload | null> {
    return Promise.resolve(null);
  }
}
