import { xyneApps } from '@/api/app-management/xyne-apps.access';
import { AccessType, isHttpsWebhookUrl } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { CreateAppInput } from '@/database/repositories/appsRepository';
import { ContractError, controller } from '@/framework/api';
import { findOrgNamesByIds } from '@/bypassAcl/workspace/api';
import { vespaQueue } from '@/queues/vespaQueue';
import { ClawAgentLookupError } from '@/services/clawAgentService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import { appSchema } from '@/vespa/src/types';
import { uploadConfig } from '@/middleware/upload';
import { UserManagementService } from '@/services/userManagementService';
import { updateAppActionStatus } from '@/utils/appActionMarkdownUtils';
import { safeWebhookFetch } from '@/utils/ssrfGuard';
import { isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { isPrCheckActionableUrl, runPrCheckAction } from '../../apps/core/prCheckAction';
import { configureWebhook, getSigningSecret, installApp, regenerateJwt } from '../../apps/core/appUtils';
import { internal } from './dashboard.helpers';

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw new ContractError(401, { error: 'Authentication required', code: 'UNAUTHORIZED' });
  return user;
}

const isNotFound = (error: unknown): error is Error => error instanceof Error && error.message.includes('not found');

async function isAclAdmin(userId: string): Promise<boolean> {
  const resource = await repositories.resources.findByName('XYNE-APPS');
  if (!resource) return false;
  return await repositories.resourceAccess.hasAccess(userId, resource.id, AccessType.ADMIN);
}

// ─── Listings and edit (replace the Zero apps / installed_apps queries and the apps.update mutator) ───

type AppRecord = NonNullable<Awaited<ReturnType<typeof repositories.apps.findById>>>;

/** The listing shape: epoch-ms times, and never the signing secret. */
function toAppListItem(app: AppRecord) {
  return {
    id: app.id,
    name: app.name,
    description: app.description ?? null,
    createdBy: app.createdBy,
    workspaceId: app.workspaceId,
    orgId: app.orgId,
    scope: app.scope,
    version: app.version,
    webhookUrl: app.webhookUrl ?? null,
    createdAt: app.createdAt.getTime(),
    updatedAt: app.updatedAt.getTime(),
  };
}

/** Rows strictly after the cursor in (createdAt desc, id desc) order. */
function afterCursor(cursorCreatedAt: number | undefined, cursorId: string | undefined) {
  if (cursorCreatedAt === undefined || cursorId === undefined) return {};
  const at = new Date(cursorCreatedAt);
  return { OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: cursorId } }] };
}

const NEWEST_FIRST = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

/** GET /app-management/list/org: ORG-scoped apps of the caller's own org. */
export const listOrgApps = controller(api.appManagement.listOrg, async (input) => {
  try {
    const user = requireUser(input.user);
    const workspace = await repositories.workspaces.findById(user.workspaceId);
    // No org, no org apps: never fall back to an unscoped listing.
    if (!workspace?.orgId) return { apps: [] };
    const { limit, cursorCreatedAt, cursorId } = input.query;
    const apps = await repositories.apps.findMany({
      where: { AND: [{ scope: 'ORG', orgId: workspace.orgId }, afterCursor(cursorCreatedAt, cursorId)] },
      orderBy: NEWEST_FIRST,
      take: limit,
    });
    return { apps: apps.map(toAppListItem) };
  } catch (error) {
    throw internal(error, 'Error listing org apps:');
  }
});

/** GET /app-management/list/marketplace: GLOBAL apps of every org. */
export const listMarketplaceApps = controller(api.appManagement.listMarketplace, async (input) => {
  try {
    requireUser(input.user);
    const { limit, cursorCreatedAt, cursorId } = input.query;
    const apps = await repositories.apps.findMany({
      where: { AND: [{ scope: 'GLOBAL' }, afterCursor(cursorCreatedAt, cursorId)] },
      orderBy: NEWEST_FIRST,
      take: limit,
    });
    return { apps: apps.map(toAppListItem) };
  } catch (error) {
    throw internal(error, 'Error listing marketplace apps:');
  }
});

/** GET /app-management/list/installed: the installs in the caller's workspace (workspace via the app's bot user). */
export const listInstalledApps = controller(api.appManagement.listInstalled, async (input) => {
  try {
    const user = requireUser(input.user);
    const { limit, cursorCreatedAt, cursorId } = input.query;
    const installs = await repositories.installedApps.findMany({
      where: { AND: [{ user: { workspaceId: user.workspaceId } }, afterCursor(cursorCreatedAt, cursorId)] },
      orderBy: NEWEST_FIRST,
      take: limit,
    });
    const apps = await repositories.apps.findMany({ where: { id: { in: Array.from(new Set(installs.map((i) => i.appId))) } } });
    const appById = new Map(apps.map((a) => [a.id, a]));
    return {
      installedApps: installs.map((i) => {
        const app = appById.get(i.appId);
        return {
          id: i.id,
          workspaceId: i.workspaceId,
          appId: i.appId,
          userId: i.userId,
          webhookUrl: i.webhookUrl ?? null,
          version: i.version ?? null,
          createdAt: i.createdAt.getTime(),
          updatedAt: i.updatedAt.getTime(),
          app: app ? toAppListItem(app) : null,
        };
      }),
    };
  } catch (error) {
    throw internal(error, 'Error listing installed apps:');
  }
});

/** POST /app-management/update/:appId: edit the app template. Only the creator may; the version is bumped so installs see an Update prompt. */
export const updateApp = controller(api.appManagement.update, async (input) => {
  try {
    const user = requireUser(input.user);
    const { appId } = input.params;
    const { name, description, webhookUrl } = input.body;
    const app = await repositories.apps.findById(appId);
    if (!app) throw new ContractError(404, { error: 'App not found', code: 'APP_NOT_FOUND' });
    if (app.createdBy !== user.id) {
      throw new ContractError(403, { error: 'Only the app creator can modify this app', code: 'FORBIDDEN' });
    }
    if (webhookUrl?.trim() && !isHttpsWebhookUrl(webhookUrl.trim())) {
      throw new ContractError(400, { error: 'Webhook URL must start with https://', code: 'INVALID_WEBHOOK_URL' });
    }
    // The per-install webhook is edited through /installed/:installedAppId; this one is the template's.
    const updated = await repositories.apps.update(appId, {
      version: { increment: 1 },
      ...(name !== undefined && { name: name.trim() }),
      ...(description !== undefined && { description: description.trim() || null }),
      ...(webhookUrl !== undefined && { webhookUrl: webhookUrl.trim() || null }),
    });
    // The Zero mutator's Vespa side effect: re-feed the app (worker fetches + maps by docId).
    vespaQueue
      .addJob({ schema: appSchema, jobType: 'feed', docId: appId })
      .catch((err) => logger.error(`Failed to queue Vespa feed for app ${appId}:`, err));
    return toAppListItem(updated);
  } catch (error) {
    throw internal(error, 'Error updating app:');
  }
});

// ─── App setup ──────────────────────────────────────────────────────────────

/** POST /app-management/create */
export const createApp = controller(api.appManagement.create, { checks: xyneApps(AccessType.WRITE) }, async (input, reply) => {
  const user = requireUser(input.user);
  try {
    const { name, description } = input.body;
    const botName = name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    const botEmail = `${botName}@app.xyne.ai`;
    if (await repositories.users.findByEmail(botEmail, user.workspaceId)) {
      throw new ContractError(409, { error: `An app with name "${name}" already exists`, code: 'DUPLICATE_APP_NAME' });
    }
    // The creator's owning org (apps are owned at the org level, created at ORG scope).
    const workspace = await repositories.workspaces.findById(user.workspaceId);
    if (!workspace?.orgId) {
      throw new ContractError(400, { error: 'Could not resolve organization for the current workspace', code: 'ORG_REQUIRED' });
    }
    const appData: CreateAppInput = { name, description, createdBy: user.id, orgId: workspace.orgId };
    const app = await repositories.apps.createApp(appData);
    // Queue Vespa indexing for the new app (worker fetches + maps by docId).
    vespaQueue
      .addJob({ schema: appSchema, jobType: 'feed', docId: app.id })
      .catch((err) => logger.error(`Failed to queue Vespa feed for app ${app.id}:`, err));
    reply.status(201);
    return app;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error creating external app:', error);
    if (error instanceof Error && error.message.includes('already exists')) {
      throw new ContractError(409, { error: error.message, code: 'DUPLICATE_APP_NAME' });
    }
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /app-management/install/:appId */
export const installAppHandler = controller(api.appManagement.install, { checks: xyneApps(AccessType.ADMIN) }, async (input, reply) => {
  reply.status(201);
  try {
    const { appId } = input.params;
    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) throw new ContractError(400, { error: 'Workspace ID is required', code: 'WORKSPACE_REQUIRED' });

    // Eligibility: ORG-scoped apps install only within the owning org; GLOBAL apps install anywhere.
    // (Install is gated to XYNE-APPS admins by the route's access check.)
    const app = await repositories.apps.findById(appId);
    if (!app) throw new ContractError(404, { error: 'App not found', code: 'APP_NOT_FOUND' });
    if (app.scope === 'ORG') {
      const workspace = await repositories.workspaces.findById(workspaceId);
      if (!workspace || workspace.orgId !== app.orgId) {
        throw new ContractError(403, { error: 'This app is not available to your workspace', code: 'APP_NOT_IN_SCOPE' });
      }
    }
    return await installApp(appId, workspaceId);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error installing external app:', error);
    // Could not tell AGENT from APP (claw-auth down / misconfigured): nothing was written; retryable.
    if (error instanceof ClawAgentLookupError) {
      throw new ContractError(503, { error: error.message, code: 'CLAW_AGENT_LOOKUP_FAILED' });
    }
    if (isNotFound(error)) throw new ContractError(404, { error: error.message, code: 'APP_NOT_FOUND' });
    // A stored webhook that is not https: the user can fix it, so say what and where (not a 500).
    if (error instanceof Error && error.message.startsWith('Invalid webhook URL')) {
      throw new ContractError(400, { error: error.message, code: 'INVALID_WEBHOOK_URL' });
    }
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /app-management/promote/:appId: ORG scope to GLOBAL (marketplace). XYNE-APPS admin only. */
export const promoteApp = controller(api.appManagement.promote, { checks: xyneApps(AccessType.ADMIN) }, async (input) => {
  try {
    const { appId } = input.params;
    const user = requireUser(input.user);
    if (!(await isAclAdmin(user.id))) {
      throw new ContractError(403, { error: 'Only a XYNE-APPS admin can promote apps to global', code: 'FORBIDDEN' });
    }
    const app = await repositories.apps.findById(appId);
    if (!app) throw new ContractError(404, { error: 'App not found', code: 'APP_NOT_FOUND' });
    if (app.scope === 'GLOBAL') throw new ContractError(409, { error: 'App is already global', code: 'ALREADY_GLOBAL' });

    // Ownership: only an admin of the app's OWN org may promote it (not just any XYNE-APPS admin).
    const workspace = await repositories.workspaces.findById(user.workspaceId);
    if (!workspace?.orgId || workspace.orgId !== app.orgId) {
      throw new ContractError(403, { error: 'You can only promote apps owned by your organization', code: 'FORBIDDEN' });
    }
    // A plain update: the Apps ACL lets an XYNE-APPS admin write any app of their org.
    return await repositories.apps.update(appId, { scope: 'GLOBAL' });
  } catch (error) {
    throw internal(error, 'Error promoting app:');
  }
});

/** POST /app-management/configureWebhook/:appId */
export const configureAppWebhook = controller(api.appManagement.configureWebhook, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
    return await configureWebhook(input.params.appId, input.body.webhookUrl, workspaceId, input.user?.id);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error configuring webhook:', error);
    if (isNotFound(error)) throw new ContractError(404, { error: error.message, code: 'INSTALLED_APP_NOT_FOUND' });
    if (error instanceof Error && error.message.includes('Invalid webhook URL')) {
      throw new ContractError(400, { error: error.message, code: 'INVALID_WEBHOOK_URL' });
    }
    if (error instanceof Error && error.message.includes('webhook host is reserved')) {
      throw new ContractError(403, {
        error: "This webhook host is reserved. Only the app's creator can point the app at it.",
        code: 'WEBHOOK_HOST_RESERVED',
      });
    }
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /app-management/regenerate-jwt/:appId: the XYNE-APPS admin or the app's creator. */
export const regenerateAppJwt = controller(api.appManagement.regenerateJwt, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const { appId } = input.params;
    const user = requireUser(input.user);
    const [app, isAdmin] = await Promise.all([repositories.apps.findById(appId), isAclAdmin(user.id)]);
    if (!app) throw new ContractError(404, { error: 'App not found', code: 'NOT_FOUND' });
    if (!isAdmin && app.createdBy !== user.id) {
      throw new ContractError(403, { error: 'Unauthorized: Only admin or app creator can regenerate JWT', code: 'FORBIDDEN' });
    }
    return await regenerateJwt(appId, user.workspaceId);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error regenerating JWT:', error);
    if (isNotFound(error)) throw new ContractError(404, { error: error.message, code: 'INSTALLED_APP_NOT_FOUND' });
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /app-management/signing-secret/:appId: the app's creator or an admin. */
export const appSigningSecret = controller(api.appManagement.signingSecret, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const user = requireUser(input.user);
    const isAdmin = await isAclAdmin(user.id);
    return await getSigningSecret(input.params.appId, user.id, isAdmin);
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting signing secret:', error);
    if (error instanceof Error && error.message.includes('Unauthorized')) {
      throw new ContractError(403, { error: error.message, code: 'FORBIDDEN' });
    }
    if (isNotFound(error)) throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

// ─── Lookups ────────────────────────────────────────────────────────────────

/** GET /app-management/bot-channels/:appId: channels the app's bot is in that the caller can also see. */
export const botChannels = controller(api.appManagement.botChannels, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const user = requireUser(input.user);
    const installedApp = await repositories.installedApps.findFirst({ where: { appId: input.params.appId } });
    if (!installedApp) throw new ContractError(404, { error: 'App is not installed', code: 'APP_NOT_INSTALLED' });

    const participations = await repositories.channelParticipants.getUserChannels(installedApp.userId);
    const channelIds = participations.map((p) => p.channelId);
    const requesterChannelIds = await repositories.channelParticipants.getAccessibleChannelIds(channelIds, user.id);
    const accessibleChannelIds = channelIds.filter((channelId) => requesterChannelIds.has(channelId));
    const channels = await repositories.channels.getChannelsByIds(accessibleChannelIds);
    return { channels: channels.map((ch) => ({ id: ch.id, name: ch.name, visibility: ch.visibility, projectId: ch.projectId })) };
  } catch (error) {
    throw internal(error, 'Error getting bot channels:');
  }
});

/** GET /app-management/project-boards/:projectId */
export const projectBoards = controller(api.appManagement.projectBoards, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const workspaceId = input.user?.workspaceId;
    if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
    const boards = await repositories.boards.findBoardsByProject(input.params.projectId);
    return {
      boards: boards
        .filter((board) => board.workspaceId === workspaceId)
        .map((board) => ({ id: board.id, name: board.name, projectId: board.projectId })),
    };
  } catch (error) {
    throw internal(error, 'Error getting project boards:');
  }
});

/** POST /app-management/org-names: org ids to names, only for the ids asked about. */
export const orgNames = controller(api.appManagement.orgNames, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const ids = Array.from(new Set(input.body.orgIds)).filter(Boolean);
    if (ids.length === 0) return { orgNames: {} };
    // Resolves names for the requested orgs, which may include the app's origin org.
    const orgs = await findOrgNamesByIds(ids);
    const names: Record<string, string> = {};
    for (const o of orgs) names[o.orgId] = o.name;
    return { orgNames: names };
  } catch (error) {
    throw internal(error, 'Error resolving org names:');
  }
});

// ─── Bot picture ────────────────────────────────────────────────────────────

/** POST /app-management/upload-picture/:appId: one multipart file `picture`, the picture of THIS workspace's bot for the app. */
export const uploadBotPicture = controller(
  api.appManagement.uploadPicture,
  { checks: xyneApps(AccessType.WRITE), upload: uploadConfig.single('picture') },
  async (input) => {
    try {
      const file = input.files?.[0];
      if (!file) throw new ContractError(400, { error: 'No file provided' });

      // Validate file type
      const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
      if (!ALLOWED_TYPES.includes(file.mimetype)) {
        throw new ContractError(400, { error: 'Invalid file type. Only JPG, PNG, and WebP are allowed.' });
      }

      // Validate file size (max 5MB)
      const MAX_FILE_SIZE = 5 * 1024 * 1024;
      if (file.size > MAX_FILE_SIZE) throw new ContractError(413, { error: 'File too large. Maximum size is 5MB.' });

      // Get THIS workspace's install (the bot user is per-install). Scope by the caller's
      // workspace so we never edit another workspace's bot. Guard workspaceId — an undefined
      // filter would un-scope the query.
      const workspaceId = input.user?.workspaceId;
      if (!workspaceId) throw new ContractError(401, { error: 'Unauthorized' });
      const installedApp = await repositories.installedApps.findFirst({ where: { appId: input.params.appId, user: { workspaceId } } });
      if (!installedApp) throw new ContractError(404, { error: 'App is not installed in this workspace', code: 'APP_NOT_INSTALLED' });

      const picture = await UserManagementService.getInstance().uploadProfilePicture(installedApp.userId, file);
      return { picture };
    } catch (error) {
      throw internal(error, 'Error uploading bot profile picture:', { error: 'Failed to upload profile picture' });
    }
  },
);

// ─── Message actions ────────────────────────────────────────────────────────

/**
 * The click forwarded: "Run PR Check" buttons are handled in-process. Any other `actionableUrl` is
 * caller-supplied, so it is forwarded via `safeWebhookFetch`, which validates the destination and
 * pins the connection to it (rebinding-safe). callerUserId is the session's user (XYNE-12145).
 * Then the message's frontmatter is updated (action → actioned). Failures are logged, never answered.
 */
async function runChatAction(action: {
  actionId: string;
  actionableUrl: string;
  context: object;
  messageId: string;
  conversationId: string;
  callerUserId: string | undefined;
}): Promise<void> {
  const { actionId, actionableUrl, context, messageId, conversationId, callerUserId } = action;
  try {
    if (isPrCheckActionableUrl(actionableUrl)) {
      await runPrCheckAction({ context: context as Record<string, unknown>, callerUserId });
    } else if (isEgressGatewayOn() && new URL(actionableUrl).protocol === 'https:') {
      // Through the egress gateway: only the status is read (the answer comes back encrypted).
      // An http URL, which the gateway never calls, stays direct below.
      const delivered = await sendExternal({
        direct: { url: actionableUrl, method: 'POST' },
        body: { actionId, context, messageId, conversationId, callerUserId },
        timeoutMs: 30_000,
        operation: 'app-actionable-url',
      });
      if (delivered.status < 200 || delivered.status >= 300) {
        logger.error(`[dispatchAction] Callback failed ${delivered.status}`);
      }
    } else {
      const callbackRes = await safeWebhookFetch(actionableUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId, context, messageId, conversationId, callerUserId }),
        redirect: 'manual', // don't follow 3xx redirects
        signal: AbortSignal.timeout(30_000),
      });
      if (!callbackRes.ok) {
        const text = await callbackRes.text().catch(() => '');
        logger.error(`[dispatchAction] Callback failed ${callbackRes.status}: ${text.slice(0, 300)}`);
      }
    }
  } catch (err) {
    logger.error('[dispatchAction] Error calling actionableUrl:', err);
  }

  try {
    await updateAppActionStatus(messageId, actionId);
  } catch (err) {
    logger.error('[dispatchAction] Error updating app action status:', err);
  }
}

const CHAT_ACTION_REQUIRED = { error: 'actionId, actionableUrl, messageId, conversationId are required' };

/**
 * POST /app-management/chat/action: a user's click on an app's message action. Acknowledged at
 * once so the client isn't blocked; the forwarding runs after (runChatAction). A field of the
 * wrong type counts as missing.
 */
export const dispatchChatAction = controller(
  api.appManagement.chatAction,
  { invalidRequest: () => new ContractError(400, CHAT_ACTION_REQUIRED) },
  async (input) => {
    const body = input.body;
    const actionId = typeof body.actionId === 'string' ? body.actionId : '';
    const actionableUrl = typeof body.actionableUrl === 'string' ? body.actionableUrl : '';
    const context = typeof body.context === 'object' && body.context !== null ? body.context : {};
    const messageId = typeof body.messageId === 'string' ? body.messageId : '';
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId : '';
    if (!actionId || !actionableUrl || !messageId || !conversationId) throw new ContractError(400, CHAT_ACTION_REQUIRED);

    // Not awaited: the answer goes out now, as the Express handler's did before it forwarded.
    void runChatAction({ actionId, actionableUrl, context, messageId, conversationId, callerUserId: input.user?.id });
    return { success: true as const };
  },
);
