import type { Action, ResourceRef, ResourceType, WorkflowAuthorizer } from '@xyne/workflow-sdk';
import {
  CONTAINER_ACTIONS,
  CREDENTIAL_ACTIONS,
  EXECUTION_ACTIONS,
  FOLDER_ACTIONS,
  TEMPLATE_ACTIONS,
  WORKFLOW_ACTIONS,
} from '@xyne/workflow-sdk';
import { AccessType } from '@xyne/shared';
import { db } from '@/database/client';
import { WORKFLOWS_SCOPE } from './constants';
import { repositories } from '@/database/repositories';
import { logger } from '@/utils/logger';
import {
  credentialPermissionId,
  gateGrantsFor,
  gateKey,
  isAppBotUser,
  roleKey,
  rolesFor,
} from './permissions';
import {
  credentialActionsFor,
  effectiveRole,
  executionActionsFor,
  folderActionsFor,
  workflowActionsFor,
  WorkflowResourceRole,
  WorkflowResourceType,
} from './rolePolicy';
import type { XyneCtx, XyneFilter, XyneResourceAttrs } from './types';

const FOLDER_FULL: readonly Action[] = [...FOLDER_ACTIONS, ...CONTAINER_ACTIONS];

const ROOT_FULL: readonly Action[] = [...CONTAINER_ACTIONS, ...CREDENTIAL_ACTIONS];

const DENIED: readonly Action[] = [];

const APPROVE: Action = 'workflow:approve';

/** The resource whose ADMIN access lets a person approve a workflow for go-live. */
const WORKFLOWS_RESOURCE_NAME = 'WORKFLOWS';

/** Answering one parked gate. Cancel and rerun stay with the run itself. */
const GATE_ANSWER: readonly Action[] = ['execution:approve'];

/** Reading a run: what a step approver holds on a run of a workflow they have no role on. */
const RUN_READ: readonly Action[] = ['execution:read'];

/** What an app bot may do on a workflow it reaches: everything but approve it for go-live. */
const WORKFLOW_BOT: readonly Action[] = WORKFLOW_ACTIONS.filter((a) => a !== APPROVE);

/** The host attributes a workflow or folder record carries (utils.attrsOf, without loading utils). */
const attrsOf = (attributes: unknown): XyneResourceAttrs | undefined =>
  attributes as XyneResourceAttrs | undefined;

/** Everything one batch decision reads, loaded once for the whole page. */
type Facts = {
  /** The workspace each run belongs to, by execution id. */
  workspaceOf: ReadonlyMap<string, string>;
  /** Whether each run's workflow is public, by workflow id (only workflows in the caller's workspace). */
  workflowPublic: ReadonlyMap<string, boolean>;
  /** The caller's explicit roles, keyed by roleKey(type, id). */
  roles: ReadonlyMap<string, WorkflowResourceRole>;
  /** An installed app's bot user: keeps workspace-wide access (see permissions.isAppBotUser). */
  isAppBot: boolean;
  /** The caller's step-approver rows on the runs' workflows: role by gateKey(workflowId, stepId). */
  gateRoles: ReadonlyMap<string, string>;
  /** The workflows the caller is a step approver on, any step. */
  approverOf: ReadonlySet<string>;
  /** WORKFLOWS ADMIN (workspace owners and admins): may approve a workflow for go-live, and manages every credential and template. */
  isWorkflowsAdmin: boolean;
};

/**
 * The host's answer to every SDK permission question.
 *
 * - Workspace first: anything in another workspace is denied, whoever asks.
 * - People: their role on the workflow or folder (sdk_resource_permissions), or viewer when it is
 *   public, else nothing (rolePolicy.ts). A run and its gates follow the run's workflow.
 * - Credentials: the same roles, held on `<workspaceId>:<name>`. Owners and editors use and manage
 *   one, a viewer (or anyone, when it is public) may only use it, and someone with neither cannot
 *   see it. Workspace admins (WORKFLOWS ADMIN) manage every credential, as in xyne-search. A run
 *   resolves its credentials as its workflow, not as a person, so this never stops a run.
 * - Templates: whoever made one, and workspace admins, may replace or delete it.
 * - Step approvers (as xyne-search): someone named on a "Wait for human" step may answer it, and
 *   read the run it parks, without a role on the workflow (stepAssignees.ts).
 * - App bot users: the workspace-wide answer they always had. Their routes are gated by the app
 *   attachment check before the SDK runs, and that check is what limits them.
 * - `workflow:approve` (go-live approval) needs WORKFLOWS ADMIN, on top of a role that lets the
 *   caller see the workflow, and is never given to the workflow's owner: nobody approves their
 *   own workflow. An admin turning on their own gated workflow therefore submits it, and another
 *   admin decides. Owners and editors do everything else.
 */
export class XyneWorkflowAuthorizer implements WorkflowAuthorizer<XyneCtx, XyneFilter> {
  async permissions(ctx: XyneCtx, ref: ResourceRef): Promise<readonly Action[]> {
    const [actions] = await this.permissionsBatch(ctx, [ref]);
    return actions ?? DENIED;
  }

  async permissionsBatch(
    ctx: XyneCtx,
    refs: readonly ResourceRef[]
  ): Promise<ReadonlyArray<readonly Action[]>> {
    const facts = await this.load(ctx, refs);
    return refs.map((ref) => this.decide(ctx, ref, facts));
  }

  /** The audit trail's actor: the session's user; null when no person is acting. */
  auditActor(ctx: XyneCtx): { userId: string } | null {
    return ctx.userId ? { userId: ctx.userId } : null;
  }

  async visibleFilter(ctx: XyneCtx, type: ResourceType): Promise<XyneFilter> {
    // A workspace admin manages every credential (decide), so their credential list is not narrowed.
    const unrestricted =
      (await this.isAppBot(ctx)) || (type === 'credential' && (await this.isWorkflowsAdmin(ctx)));
    return { workspaceId: ctx.workspaceId, userId: ctx.userId, unrestricted };
  }

  private async load(ctx: XyneCtx, refs: readonly ResourceRef[]): Promise<Facts> {
    const executionIds: string[] = [];
    const runWorkflowIds: string[] = [];
    const roleRefs: Array<{ type: WorkflowResourceType; id: string }> = [];

    for (const ref of refs) {
      if (ref.type === 'workflow')
        roleRefs.push({ type: WorkflowResourceType.Workflow, id: ref.id });
      if (ref.type === 'folder') roleRefs.push({ type: WorkflowResourceType.Folder, id: ref.id });
      if (ref.type === 'credential') {
        const workspaceId = attrsOf(ref.record.attributes)?.workspaceId;
        if (workspaceId !== undefined) {
          roleRefs.push({
            type: WorkflowResourceType.Credential,
            id: credentialPermissionId(workspaceId, ref.id),
          });
        }
      }
      if (ref.type === 'execution') {
        executionIds.push(ref.id);
        runWorkflowIds.push(ref.record.workflowId);
      }
      if (ref.type === 'approvalStep') {
        executionIds.push(ref.record.executionId);
        runWorkflowIds.push(ref.record.workflowId);
      }
    }
    for (const id of runWorkflowIds) roleRefs.push({ type: WorkflowResourceType.Workflow, id });

    const needsCaller = refs.some((ref) => ref.type !== 'root');
    const gateWorkflowIds = dedupeIds(runWorkflowIds);
    const needsAdmin = refs.some(
      (ref) => ref.type === 'root' ||
        ref.type === 'workflow' ||
        ref.type === 'credential' ||
        ref.type === 'template'
    );
    const [workspaceOf, workflowPublic, roles, isAppBot, gateRows, isWorkflowsAdmin] =
      await Promise.all([
        this.executionWorkspaces(executionIds),
        this.workflowsPublic(runWorkflowIds),
        needsCaller
          ? rolesFor(ctx.userId, dedupe(roleRefs))
          : Promise.resolve(new Map<string, WorkflowResourceRole>()),
        needsCaller ? this.isAppBot(ctx) : Promise.resolve(false),
        gateGrantsFor(ctx.userId, gateWorkflowIds),
        needsAdmin ? this.isWorkflowsAdmin(ctx) : Promise.resolve(false),
      ]);
    const gateRoles = new Map(gateRows.map((row) => [row.resourceId, row.role]));
    const approverOf = new Set(
      gateRows.map((row) => row.resourceId.slice(0, row.resourceId.indexOf(':')))
    );
    return {
      workspaceOf,
      workflowPublic,
      roles,
      isAppBot,
      gateRoles,
      approverOf,
      isWorkflowsAdmin,
    };
  }

  private decide(ctx: XyneCtx, ref: ResourceRef, facts: Facts): readonly Action[] {
    switch (ref.type) {
      case 'root':
        // Shows the "Submitted" review queue to those who may approve.
        return facts.isWorkflowsAdmin ? [...ROOT_FULL, APPROVE] : ROOT_FULL;

      case 'workflow': {
        const attrs = attrsOf(ref.record.attributes);
        if (!this.sameWorkspace(ctx, attrs)) return DENIED;
        if (facts.isAppBot) return WORKFLOW_BOT;
        const role = effectiveRole(
          facts.roles.get(roleKey(WorkflowResourceType.Workflow, ref.id)),
          attrs?.isPublic
        );
        const actions = workflowActionsFor(role);
        const mayApprove =
          facts.isWorkflowsAdmin && role !== null && role !== WorkflowResourceRole.Owner;
        return mayApprove ? [...actions, APPROVE] : actions;
      }

      case 'folder': {
        const attrs = attrsOf(ref.record.attributes);
        if (!this.sameWorkspace(ctx, attrs)) return DENIED;
        if (facts.isAppBot) return FOLDER_FULL;
        return folderActionsFor(
          effectiveRole(
            facts.roles.get(roleKey(WorkflowResourceType.Folder, ref.id)),
            attrs?.isPublic
          )
        );
      }

      case 'credential': {
        const attrs = attrsOf(ref.record.attributes);
        if (!this.sameWorkspace(ctx, attrs)) return DENIED;
        if (facts.isAppBot || facts.isWorkflowsAdmin) return CREDENTIAL_ACTIONS;
        const role = effectiveRole(
          facts.roles.get(
            roleKey(WorkflowResourceType.Credential, credentialPermissionId(ctx.workspaceId, ref.id))
          ),
          attrs?.isPublic
        );
        return credentialActionsFor(role);
      }

      case 'template': {
        const attrs = attrsOf(ref.record.attributes);
        if (!this.sameWorkspace(ctx, attrs)) return DENIED;
        const isAuthor = attrs?.createdByUserId === ctx.userId;
        return isAuthor || facts.isWorkflowsAdmin ? TEMPLATE_ACTIONS : ['template:read'];
      }

      case 'execution': {
        if (facts.workspaceOf.get(ref.id) !== ctx.workspaceId) return DENIED;
        if (facts.isAppBot) return EXECUTION_ACTIONS;
        const role = this.runWorkflowRole(ref.record.workflowId, facts);
        if (role !== null) return executionActionsFor(role);
        // No role, but named on one of its steps: they must be able to open the run to answer it.
        return facts.approverOf.has(ref.record.workflowId) ? RUN_READ : DENIED;
      }

      case 'approvalStep': {
        if (facts.workspaceOf.get(ref.record.executionId) !== ctx.workspaceId) return DENIED;
        if (facts.isAppBot) return GATE_ANSWER;
        // Named on this step (and not as a viewer): may act on it, whatever they hold on the workflow.
        const named = facts.gateRoles.get(gateKey(ref.record.workflowId, ref.record.stepId));
        if (named !== undefined && named !== WorkflowResourceRole.Viewer) return EXECUTION_ACTIONS;
        // Otherwise the workflow role decides: owners and editors act, viewers only read.
        return executionActionsFor(this.runWorkflowRole(ref.record.workflowId, facts));
      }
    }
  }

  /** The caller's role on a run's workflow: their grant, else viewer if it is public, else none. */
  private runWorkflowRole(workflowId: string, facts: Facts): WorkflowResourceRole | null {
    return effectiveRole(
      facts.roles.get(roleKey(WorkflowResourceType.Workflow, workflowId)),
      facts.workflowPublic.get(workflowId)
    );
  }

  /** Fails closed: an unconfigured resource or a failed lookup means nobody approves. */
  private async isWorkflowsAdmin(ctx: XyneCtx): Promise<boolean> {
    try {
      const resource = await repositories.resources.findByName(WORKFLOWS_RESOURCE_NAME);
      if (!resource) {
        logger.warn(
          '[workflows] WORKFLOWS resource is not configured — nobody can approve a workflow for go-live. Run scripts/seed-acl.ts.'
        );
        return false;
      }
      return await repositories.resourceAccess.hasAccess(ctx.userId, resource.id, AccessType.ADMIN);
    } catch (err) {
      logger.error('[workflows] could not decide go-live approval rights:', err);
      return false;
    }
  }

  /** Fails closed: if the caller cannot be identified as an app bot, they are treated as a person. */
  private async isAppBot(ctx: XyneCtx): Promise<boolean> {
    try {
      return await isAppBotUser(ctx.userId);
    } catch (err) {
      logger.error('[workflows] could not read the caller’s user type:', err);
      return false;
    }
  }

  /**
   * The workspace each run belongs to, from the run's own tenant key (execution records carry no
   * attributes). A plain query under the caller's WorkflowExecution ACL: a run the caller cannot
   * see is not returned, so it is denied (a guest only sees runs of workflows on tickets they can
   * reach).
   */
  private async executionWorkspaces(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await db.workflowExecution.findMany({
      where: { id: { in: [...new Set(ids)] }, ...WORKFLOWS_SCOPE },
      select: { id: true, workspaceId: true },
    });
    return new Map(rows.map((row) => [row.id, row.workspaceId]));
  }

  /** Whether each run's workflow is public. Tenant-scoped: a workflow elsewhere is absent, and its runs are denied above anyway. */
  private async workflowsPublic(ids: readonly string[]): Promise<ReadonlyMap<string, boolean>> {
    if (ids.length === 0) return new Map();
    const rows = await db.workflow.findMany({
      where: { id: { in: [...new Set(ids)] }, ...WORKFLOWS_SCOPE },
      select: { id: true, isPublic: true },
    });
    return new Map(rows.map((row) => [row.id, row.isPublic]));
  }

  private sameWorkspace(ctx: XyneCtx, attrs: { workspaceId?: string } | undefined): boolean {
    const workspaceId = attrs?.workspaceId;
    return workspaceId !== undefined && workspaceId === ctx.workspaceId;
  }
}

const dedupeIds = (ids: readonly string[]): string[] => [...new Set(ids)];

const dedupe = <T extends { type: string; id: string }>(refs: readonly T[]): T[] => {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.type}:${ref.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
