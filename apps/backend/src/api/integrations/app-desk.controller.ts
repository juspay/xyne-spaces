import { AppPermissionStatus, AppPermissionType, ChannelRole, ChannelType, isDeskChannelType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { appDeskService } from '@/services/appDeskService';
import { emitEmailSent } from '@/automations/triggers/email-sent.trigger';
import { resolveAppDeskInstalledAppId } from '@/integrations/core/deskSources';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { isDeskOwnerOrChannelAdmin } from '@/utils/channelMembership';
import { z } from 'zod';
import { ContractError, controller } from '@/framework/api';

const TAG = '[AppDesk]';
const APPROVED_STATUSES = [AppPermissionStatus.APPROVED, AppPermissionStatus.PENDINGDELETE];

const externalSourceRepository = new ExternalSourceRepository();
const channelParticipantRepository = new ChannelParticipantRepository();


/** The desk channel the caller may manage; throws checkAppDeskManager's refusal (404 / 400 / 403). */
export async function authorizeAppDeskManager(
  channelId: string,
  userId: string,
  workspaceId: string,
): Promise<{ id: string; name: string; type: string }> {
  const verdict = await checkAppDeskManager(channelId, userId, workspaceId);
  if (!verdict.ok) throw new ContractError(verdict.status, { error: verdict.error });
  return verdict.channel;
}

/**
 * Typed routes (integrations/routes/app-desk.ts before): no req/res, same answers.
 *
 * The same rule as a verdict instead of a response (typed routes have no `res`): 404 also on a
 * workspace mismatch (no cross-workspace leak), 400 for a non-desk channel, 403 for anyone but
 * the channel creator, the desk owner or a channel admin.
 */
export async function checkAppDeskManager(
  channelId: string,
  userId: string,
  workspaceId: string,
): Promise<{ ok: true; channel: { id: string; name: string; type: string } } | { ok: false; status: number; error: string }> {
  const channel = await db.channel.findUnique({
    where: { id: channelId },
    select: { id: true, name: true, createdBy: true, type: true, workspaceId: true },
  });

  // 404 on workspace mismatch too — don't leak cross-workspace channel existence.
  if (!channel || channel.workspaceId !== workspaceId) return { ok: false, status: 404, error: 'Channel not found' };
  if (!isDeskChannelType(channel.type)) return { ok: false, status: 400, error: 'Channel is not a desk channel' };

  if (channel.createdBy !== userId) {
    const pref = await db.emailChannelPreference.findUnique({
      where: { channelId },
      select: { ownerUserId: true },
    });
    if (!(await isDeskOwnerOrChannelAdmin(channelId, userId, pref?.ownerUserId))) {
      return { ok: false, status: 403, error: 'Only the desk owner can manage this integration' };
    }
  }
  return { ok: true, channel };
}

type DeskInstall = { id: string; userId: string; app: { name: string } };
type DeskInstallResult =
  | { ok: true; installedApp: DeskInstall }
  | { ok: false; error: { status: number; message: string } };

/** Mirrors channelController's APP-channel validation: workspace-local install + effective desk:WRITE grant. */
async function findDeskWritableInstall(
  installedAppId: string,
  workspaceId: string,
): Promise<DeskInstallResult> {
  const installedApp = await db.installedApps.findUnique({
    where: { id: installedAppId },
    select: { id: true, userId: true, app: { select: { name: true } }, user: { select: { workspaceId: true } } },
  });
  if (!installedApp || installedApp.user.workspaceId !== workspaceId) {
    return { ok: false, error: { status: 404, message: 'App is not installed in this workspace' } };
  }
  const hasDeskWrite = await db.installedAppPermission.findFirst({
    where: {
      installedAppId,
      status: { in: APPROVED_STATUSES },
      permission: { name: 'desk', type: AppPermissionType.WRITE },
    },
    select: { id: true },
  });
  if (!hasDeskWrite) {
    return {
      ok: false,
      error: { status: 403, message: 'App must have the desk:write permission to back a desk' },
    };
  }
  return { ok: true, installedApp };
}

export const listDeskApps = controller(api.integrations.appDesk.apps, async (input) => {
  try {
    const workspaceId = input.user!.workspaceId!;

    const installedApps = await db.installedApps.findMany({
      where: {
        user: { workspaceId },
        installedAppPermissions: {
          some: {
            status: { in: APPROVED_STATUSES },
            permission: { name: 'desk', type: AppPermissionType.WRITE },
          },
        },
      },
      select: {
        id: true,
        appId: true,
        app: { select: { name: true, description: true } },
      },
    });

    const appDeskSources = await db.externalSource.findMany({
      where: { sourceType: 'app-desk', isActive: true, workspaceId },
      select: { name: true, externalIdentifier: true },
    });
    const deskCountByInstall = new Map<string, number>();
    for (const source of appDeskSources) {
      const installedAppId = resolveAppDeskInstalledAppId(source);
      if (!installedAppId) continue;
      deskCountByInstall.set(installedAppId, (deskCountByInstall.get(installedAppId) ?? 0) + 1);
    }

    const eligible = installedApps.map(a => ({
      installedAppId: a.id,
      appId: a.appId,
      name: a.app.name,
      description: a.app.description,
      deskCount: deskCountByInstall.get(a.id) ?? 0,
    }));

    return { apps: eligible };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Error listing eligible apps`, { error });
    throw new ContractError(500, { error: 'Failed to list apps' });
  }
});


export const replyFromAppDesk = controller(api.integrations.appDesk.reply, async (input) => {
  try {
    const { conversationId } = input.params;
    const { body, attachmentIds } = input.body as { body?: string; attachmentIds?: string[] };
    const userId = input.user!.id;

    const ids = Array.isArray(attachmentIds) ? attachmentIds : [];
    if ((!body || typeof body !== 'string' || body.trim().length === 0) && ids.length === 0) {
      throw new ContractError(400, { error: 'body or at least one attachment is required' });
    }

    // This route delivers agent-authored content to a third-party webhook, and it
    // now reaches conversations on any desk channel — so it must prove the caller
    // belongs to the conversation's workspace and channel before routing anything.
    // Mirrors ChannelsACL: workspace-scoped, then PUBLIC or participant. Desk
    // channels are browsable un-joined and SupportScreen renders the app composer
    // without gating on membership, so requiring participation alone would show an
    // agent a composer that 403s on send.
    const conversation = await db.conversation.findFirst({
      where: {
        conversationId,
        channel: {
          workspaceId: input.user!.workspaceId!,
          OR: [{ visibility: 'PUBLIC' }, { participants: { some: { userId } } }],
        },
      },
      select: { channelId: true },
    });
    if (!conversation) {
      throw new ContractError(404, { error: 'Conversation not found' });
    }

    const result = await appDeskService.sendAppReply({
      conversationId,
      body: (body ?? '').trim(),
      userId,
      attachmentIds: ids,
    });
    void emitEmailSent(result.emailId);

    return result;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error(`${TAG} Error sending app reply`, { error });
    const message = error instanceof Error ? error.message : 'Failed to send app reply';
    throw new ContractError(500, { error: message });
  }
});

interface ConnectedAppEntry {
  sourceId: string;
  installedAppId: string;
  appName: string | null;
  isActive: boolean;
  createdAt: Date;
}

async function listConnectedApps(channelId: string): Promise<ConnectedAppEntry[]> {
  const sources = await externalSourceRepository.listChannelAppSources(channelId);
  const installedAppIds = sources
    .map(resolveAppDeskInstalledAppId)
    .filter((id): id is string => Boolean(id));

  const installedApps = installedAppIds.length
    ? await db.installedApps.findMany({
        where: { id: { in: installedAppIds } },
        select: { id: true, app: { select: { name: true } } },
      })
    : [];
  const appNameByInstallId = new Map(installedApps.map(a => [a.id, a.app.name]));

  return sources.flatMap(source => {
    const installedAppId = resolveAppDeskInstalledAppId(source);
    if (!installedAppId) return [];
    return [{
      sourceId: source.id,
      installedAppId,
      appName: appNameByInstallId.get(installedAppId) ?? null,
      isActive: source.isActive,
      createdAt: source.createdAt,
    }];
  });
}

export const listChannelApps = controller(api.integrations.appDesk.channelApps, async (input) => {
    try {
      const { channelId } = input.params;
      await authorizeAppDeskManager(
        channelId, input.user!.id, input.user!.workspaceId!
      );

      return { success: true, apps: await listConnectedApps(channelId) };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error listing connected apps`, { error });
      throw new ContractError(500, { success: false, error: 'Failed to list connected apps' });
    }
  });

const ConnectAppBodySchema = z.object({
  installedAppId: z.string().trim().min(1),
});

export const connectChannelApp = controller(api.integrations.appDesk.connectApp, async (input, reply) => {
    try {
      const { channelId } = input.params;
      const { installedAppId } = input.body as z.infer<typeof ConnectAppBodySchema>;

      await authorizeAppDeskManager(
        channelId, input.user!.id, input.user!.workspaceId!
      );

      const validation = await findDeskWritableInstall(installedAppId, input.user!.workspaceId!);
      if (!validation.ok) {
        throw new ContractError(validation.error.status, { success: false, error: validation.error.message });
      }

      const { source, outcome } = await externalSourceRepository.connectAppToChannel({
        channelId,
        installedAppId,
        workspaceId: input.user!.workspaceId!,
        displayName: validation.installedApp.app.name,
      });

      // The binding alone is not enough to let the app post. Inbound runs through
      // validateChannelAccessForPost, and ChannelsACL only exposes a channel that
      // is PUBLIC or that the caller participates in — so without this the app's
      // bot user cannot even see a private desk and every push 404s. Mirrors the
      // legacy APP-channel creation path (channelController.ts). Idempotent, and
      // deliberately runs before the already-connected check so that re-POSTing
      // repairs bindings created before this was added.
      await channelParticipantRepository.addParticipant(
        channelId,
        validation.installedApp.userId,
        ChannelRole.MEMBER,
      );

      if (outcome === 'already-connected') {
        throw new ContractError(409, { success: false, error: 'App is already connected to this channel' });
      }

      logger.info(`${TAG} App connected to desk channel`, {
        channelId, installedAppId, sourceId: source.id, outcome,
      });
      reply.status(outcome === 'created' ? 201 : 200);
      return {
        success: true,
        app: {
          sourceId: source.id,
          installedAppId,
          appName: validation.installedApp.app.name,
          isActive: true,
          createdAt: source.createdAt,
        },
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      // Concurrent connect raced the unique name — treat as an existing binding.
      if ((error as { code?: string })?.code === 'P2002') {
        throw new ContractError(409, { success: false, error: 'App is already connected to this channel' });
      }
      logger.error(`${TAG} Error connecting app to channel`, { error });
      throw new ContractError(500, { success: false, error: 'Failed to connect app to channel' });
    }
  });

export const disconnectChannelApp = controller(api.integrations.appDesk.disconnectApp, async (input) => {
    try {
      const { channelId, installedAppId } = input.params;
      await authorizeAppDeskManager(
        channelId, input.user!.id, input.user!.workspaceId!
      );

      const source = await externalSourceRepository.findChannelAppSource(channelId, installedAppId);
      if (!source || !source.isActive) {
        throw new ContractError(404, { success: false, error: 'App is not connected to this channel' });
      }

      // Soft disconnect — the row (and its ExternalMessage history) is preserved.
      await db.externalSource.update({ where: { id: source.id }, data: { isActive: false } });
      logger.info(`${TAG} App disconnected from desk channel`, {
        channelId, installedAppId, sourceId: source.id,
      });
      return { success: true, message: 'App disconnected from channel' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error disconnecting app from channel`, { error });
      throw new ContractError(500, { success: false, error: 'Failed to disconnect app from channel' });
    }
  });

/**
 * @deprecated Superseded by the per-app `/channels/:channelId/apps` endpoints.
 *
 * These two address a *channel*, not an (app, channel) pair, so they cannot express
 * "disconnect app B, keep app A" — they pick a row with an unordered findFirst.
 *
 * Current source no longer calls them. They remain for clients still running a
 * pre-deploy dashboard bundle: a browser tab that has not reloaded, and an Electron
 * window, which wraps the deployed dashboard (config.useBundledUI is false in every
 * profile) but can stay open for days — and would serve a frozen bundle outright if
 * anyone runs USE_BUNDLED_UI=true.
 *
 * Do not delete on a release schedule; both handlers log a warn on every call, so
 * remove them only once that log line has been silent across a full desktop-restart
 * cycle.
 *
 * assertLegacySingleAppDesk keeps them honest in the meantime: they refuse any
 * channel whose app binding they cannot resolve unambiguously.
 */
async function assertLegacySingleAppDesk(channel: { id: string; type: string }): Promise<void> {
  if (channel.type !== ChannelType.APP) {
    throw new ContractError(400, { error: 'This channel is not an App desk. Manage its connected apps per app instead.' });
  }
  const appSourceCount = await db.externalSource.count({
    where: { channelId: channel.id, sourceType: 'app-desk' },
  });
  if (appSourceCount > 1) {
    throw new ContractError(409, { error: 'This desk has multiple connected apps. Disconnect or reconnect a specific app instead.' });
  }
}

/** @deprecated Use DELETE /channels/:channelId/apps/:installedAppId — see note above. */
export const disconnectAppDesk = controller(api.integrations.appDesk.disconnect, async (input) => {
    try {
      const { channelId } = input.params;
      const authorized = await authorizeAppDeskManager(
        channelId, input.user!.id, input.user!.workspaceId!
      );
      await assertLegacySingleAppDesk(authorized);

      const source = await db.externalSource.findFirst({
        where: { channelId, sourceType: 'app-desk', isActive: true },
        select: { id: true },
      });
      if (!source) {
        throw new ContractError(404, { error: 'No active integration found for this channel' });
      }

      await db.externalSource.update({ where: { id: source.id }, data: { isActive: false } });
      logger.warn(`${TAG} App desk disconnected via deprecated whole-channel route`, {
        channelId, sourceId: source.id,
      });
      return { message: 'Xyne App desk disconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error disconnecting app desk`, { error });
      throw new ContractError(500, { error: 'Failed to disconnect app desk' });
    }
  });

/** @deprecated Use POST /channels/:channelId/apps — see note above. */
export const reconnectAppDesk = controller(api.integrations.appDesk.reconnect, async (input) => {
    try {
      const { channelId } = input.params;
      const authorized = await authorizeAppDeskManager(
        channelId, input.user!.id, input.user!.workspaceId!
      );
      await assertLegacySingleAppDesk(authorized);

      const source = await db.externalSource.findFirst({
        where: { channelId, sourceType: 'app-desk', isActive: false },
        orderBy: { createdAt: 'desc' },
        select: { id: true, name: true, externalIdentifier: true },
      });
      if (!source) {
        throw new ContractError(404, { error: 'No disconnected integration found for this channel' });
      }

      const installedAppId = resolveAppDeskInstalledAppId(source);
      if (!installedAppId) {
        throw new ContractError(400, { error: 'App-desk source is missing its backing install' });
      }
      const validation = await findDeskWritableInstall(installedAppId, input.user!.workspaceId!);
      if (!validation.ok) {
        throw new ContractError(400, {
          error: 'The app backing this desk is no longer installed or has lost desk:write access',
        });
      }

      await db.externalSource.update({ where: { id: source.id }, data: { isActive: true } });
      logger.warn(`${TAG} App desk reconnected via deprecated whole-channel route`, {
        channelId, sourceId: source.id, installedAppId,
      });
      return { message: 'Xyne App desk reconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Error reconnecting app desk`, { error });
      throw new ContractError(500, { error: 'Failed to reconnect app desk' });
    }
  });

