import { api } from '@xyne/spec';
import { AccessDeniedError, ResourceNotFoundError } from '@xyne/workflow-sdk';
import type { Action } from '@xyne/workflow-sdk';
import { UserType } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { repositories } from '@/database/repositories';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import {
  credentialPermissionId,
  grantRole,
  listGrants,
  readPublic,
  revokeRole,
  setPublic,
} from '@/workflowsV2/permissions';
import { WorkflowResourceRole, WorkflowResourceType } from '@/workflowsV2/rolePolicy';
import {
  CredentialChangedError,
  readCredentialHosts,
  setCredentialHosts,
} from '@/workflowsV2/credentialHosts';
import {
  CredentialHostsError,
  CredentialSecretNeededError,
} from '@/workflowsV2/encryption/sealedCredential';
import { ctxOf } from '@/workflowsV2/router';
import { workflowRuntime } from '@/workflowsV2/runtime';
import type { XyneCtx } from '@/workflowsV2/types';
import { invalidRequest } from './settings.controller';

// ─── Workflow, folder and credential sharing (/workflows-v2/sharing/...), session ───────────────
// Host policy, not the package's: the SDK defines the share actions but no route that shares. Every
// route here asks the SDK for the caller's permittedActions on the resource first, so the guard is
// the same computation the runtime enforces (authorizer.ts) and cannot drift from it. Mirrors
// xyne-search's app/workflows/share.ts.

const contracts = api.workflowsV2.sharing;
const options = { invalidRequest };

type WireType = 'workflows' | 'folders' | 'credentials';

const TYPE_OF: Record<WireType, WorkflowResourceType> = {
  workflows: WorkflowResourceType.Workflow,
  folders: WorkflowResourceType.Folder,
  credentials: WorkflowResourceType.Credential,
};

const typeOf = (wire: WireType): WorkflowResourceType => TYPE_OF[wire];

/** A credential has no share action of its own: whoever may manage it may share it. */
const SHARE_ACTION: Record<WorkflowResourceType, Action> = {
  [WorkflowResourceType.Workflow]: 'workflow:share',
  [WorkflowResourceType.Folder]: 'folder:share',
  [WorkflowResourceType.Credential]: 'credential:manage',
};

/**
 * The resourceId a role is stored under. A credential is named by its name in the route, and its
 * roles are held on `<workspaceId>:<name>` (permissions.credentialPermissionId).
 */
const grantIdOf = (ctx: XyneCtx, type: WorkflowResourceType, id: string): string =>
  type === WorkflowResourceType.Credential ? credentialPermissionId(ctx.workspaceId, id) : id;

/** The caller's actions on the resource, via the SDK: 404 when it does not exist or they cannot see it. */
async function permittedActions(
  ctx: XyneCtx,
  type: WorkflowResourceType,
  id: string
): Promise<readonly Action[]> {
  try {
    if (type === WorkflowResourceType.Credential) {
      // Null when it does not exist or the caller may not see it.
      const credential = await workflowRuntime.getCredentialByName(ctx, id);
      if (!credential) throw new ContractError(404, { error: 'Not found' });
      return credential.permittedActions ?? [];
    }
    const record =
      type === WorkflowResourceType.Workflow
        ? await workflowRuntime.getWorkflow(ctx, id)
        : await workflowRuntime.getFolder(ctx, id);
    return record.permittedActions;
  } catch (error) {
    // A resource the caller may not read is answered as one that does not exist.
    if (error instanceof AccessDeniedError || error instanceof ResourceNotFoundError) {
      throw new ContractError(404, { error: 'Not found' });
    }
    throw error;
  }
}

async function requireShare(ctx: XyneCtx, type: WorkflowResourceType, id: string): Promise<void> {
  const actions = await permittedActions(ctx, type, id);
  if (!actions.includes(SHARE_ACTION[type])) {
    throw new ContractError(403, { error: 'You do not have permission to share this' });
  }
}

/** The session's ctx; a missing principal is a 401, not a 500. */
function sessionCtx(user: AuthenticatedUser | undefined): XyneCtx {
  try {
    return ctxOf(user);
  } catch {
    throw new ContractError(401, { error: 'Unauthorized' });
  }
}

/** Anything that is not a refusal of ours is logged and answered as a 500 without its text. */
function internal(error: unknown, route: string): never {
  if (error instanceof ContractError) throw error;
  logger.error(`[workflows] sharing ${route} failed`, error);
  throw new ContractError(500, { error: 'Internal error' });
}

/** GET /workflows-v2/sharing/:resourceType/:id */
export const workflowsSharingGet = controller(contracts.get, options, async ({ params, user }) => {
  try {
    const ctx = sessionCtx(user);
    const type = typeOf(params.resourceType);
    const actions = await permittedActions(ctx, type, params.id);
    const [grants, isPublic] = await Promise.all([
      listGrants(type, grantIdOf(ctx, type, params.id)),
      readPublic(type, params.id),
    ]);
    return { grants, isPublic: isPublic ?? false, canShare: actions.includes(SHARE_ACTION[type]) };
  } catch (error) {
    internal(error, 'get');
  }
});

/** POST /workflows-v2/sharing/:resourceType/:id/grants */
export const workflowsSharingGrant = controller(
  contracts.grant,
  options,
  async ({ params, body, user }) => {
    try {
      const ctx = sessionCtx(user);
      const type = typeOf(params.resourceType);
      await requireShare(ctx, type, params.id);

      // Looked up inside the caller's workspace, so someone outside it is not found rather than granted.
      const target = await repositories.users.findByEmailCaseInsensitive(
        body.email.trim(),
        ctx.workspaceId
      );
      if (!target || target.userType !== UserType.USER) {
        throw new ContractError(404, { error: 'No member of this workspace has that email' });
      }
      const resourceId = grantIdOf(ctx, type, params.id);
      const existing = await listGrants(type, resourceId);
      if (
        existing.some(
          (grant) => grant.userId === target.id && grant.role === WorkflowResourceRole.Owner
        )
      ) {
        throw new ContractError(400, { error: 'The owner’s role cannot be changed' });
      }

      await grantRole({
        workspaceId: ctx.workspaceId,
        userId: target.id,
        type,
        resourceId,
        role: body.role,
      });
      logger.info(
        `[workflows] ${ctx.userId} gave ${target.id} ${body.role} on ${type} ${params.id}`
      );
      return { userId: target.id, role: body.role };
    } catch (error) {
      internal(error, 'grant');
    }
  }
);

/** DELETE /workflows-v2/sharing/:resourceType/:id/grants/:userId */
export const workflowsSharingRevoke = controller(
  contracts.revoke,
  options,
  async ({ params, user }) => {
    try {
      const ctx = sessionCtx(user);
      const type = typeOf(params.resourceType);
      await requireShare(ctx, type, params.id);
      await revokeRole({
        userId: params.userId,
        type,
        resourceId: grantIdOf(ctx, type, params.id),
      });
      logger.info(`[workflows] ${ctx.userId} removed ${params.userId} from ${type} ${params.id}`);
      return { revoked: true as const };
    } catch (error) {
      internal(error, 'revoke');
    }
  }
);

/** PUT /workflows-v2/sharing/:resourceType/:id/public */
export const workflowsSharingSetPublic = controller(
  contracts.setPublic,
  options,
  async ({ params, body, user }) => {
    try {
      const ctx = sessionCtx(user);
      const type = typeOf(params.resourceType);
      await requireShare(ctx, type, params.id);
      await setPublic(type, params.id, body.isPublic);
      logger.info(
        `[workflows] ${ctx.userId} set ${type} ${params.id} public=${String(body.isPublic)}`
      );
      return { isPublic: body.isPublic };
    } catch (error) {
      internal(error, 'setPublic');
    }
  }
);

// ─── A credential's hosts (/workflows-v2/sharing/credentials/:id/hosts) ─────────────────────────
// Where its secret may be sent: reading needs the credential to be visible, changing needs
// `credential:manage`, the same action that shares it.

/** GET /workflows-v2/sharing/credentials/:id/hosts */
export const workflowsSharingGetCredentialHosts = controller(
  contracts.getCredentialHosts,
  options,
  async ({ params, user }) => {
    try {
      const ctx = sessionCtx(user);
      const actions = await permittedActions(ctx, WorkflowResourceType.Credential, params.id);
      const stored = await readCredentialHosts(ctx.workspaceId, params.id);
      if (stored === null) throw new ContractError(404, { error: 'Not found' });
      return { ...stored, canChange: actions.includes('credential:manage') };
    } catch (error) {
      internal(error, 'getCredentialHosts');
    }
  }
);

/** PUT /workflows-v2/sharing/credentials/:id/hosts */
export const workflowsSharingSetCredentialHosts = controller(
  contracts.setCredentialHosts,
  options,
  async ({ params, body, user }) => {
    try {
      const ctx = sessionCtx(user);
      const actions = await permittedActions(ctx, WorkflowResourceType.Credential, params.id);
      if (!actions.includes('credential:manage')) {
        throw new ContractError(403, { error: 'You do not have permission to change this' });
      }
      const hosts = await setCredentialHosts(ctx.workspaceId, params.id, body.hosts, {
        secrets: body.secrets,
      });
      if (hosts === null) throw new ContractError(404, { error: 'Not found' });
      logger.info(
        `[workflows] ${ctx.userId} set the hosts of credential ${params.id} (${hosts.length})`
      );
      return { hosts };
    } catch (error) {
      if (error instanceof CredentialHostsError) {
        throw new ContractError(400, { error: error.message });
      }
      if (error instanceof CredentialChangedError) {
        throw new ContractError(409, { error: error.message });
      }
      if (error instanceof CredentialSecretNeededError) {
        throw new ContractError(400, { error: error.message });
      }
      internal(error, 'setCredentialHosts');
    }
  }
);
