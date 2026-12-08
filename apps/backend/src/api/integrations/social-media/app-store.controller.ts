/**
 * Typed routes (integrations/routes/social-media/app-store.ts before): no req/res, same answers.

 */
import { api, APP_STORE_KEY_ID_PATTERN, IOS_BUNDLE_ID_PATTERN } from '@xyne/shared';
import { z } from 'zod';
import { db } from '@/database/client';
import { encrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import {
  appStoreClient,
  AppStoreApiError,
  type AppStoreCredentials,
} from '@/integrations/adapters/social-media/app-store/client';
import { buildAppStoreSourceRecords } from '@/integrations/adapters/social-media/app-store/sourceRecords';
import { authorizeSocialMediaManager } from '@/integrations/routes/social-media/access';
import { ContractError, controller, type HandlerInput } from '@/framework/api';
import { newConnectId } from '@/database/connectGroup';
import { ChannelType } from '@xyne/shared';
import { ChannelScopeType } from '@xyne/shared';
import { ChannelVisibility } from '@xyne/shared';
import { createConnectGroupForEntity } from '@/database/connectGroup';
import { ConnectEntityType } from '@/database/connectGroup';
import { ChannelRole } from '@xyne/shared';
import { DeskType } from '@xyne/shared';
import { EmailMergeMode } from '@xyne/shared';
import { BoardType } from '@xyne/shared';

const TAG = '[AppStoreRoutes]';

const credentialsSchema = z.object({
  keyId: z.string().trim().regex(APP_STORE_KEY_ID_PATTERN),
  privateKey: z.string().trim().min(1),
});

const applicationsSchema = z
  .array(
    z.object({
      bundleId: z.string().trim().regex(IOS_BUNDLE_ID_PATTERN),
    }),
  )
  .min(1)
  .max(20)
  .refine(
    (applications) =>
      new Set(applications.map((application) => application.bundleId)).size === applications.length,
    { message: 'Bundle ids must be unique' },
  );

const connectSchema = credentialsSchema.extend({
  channelName: z.string().trim().min(1).max(120),
  applications: applicationsSchema,
  projectId: z.string().min(1),
  boardId: z.string().min(1),
  assigneeUserGroupId: z.string().min(1).optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE', 'public', 'private']).default('PUBLIC'),
});

class AppStoreConnectError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// 403, never 401: the dashboard logs the user out on any 401.
const APP_STORE_KEY_REJECTED =
  'App Store Connect rejected this key. This desk needs an Individual key ' +
  '(Users and Access > Integrations > App Store Connect API); Team keys are not supported.';

async function resolveApplications(
  credentials: AppStoreCredentials,
  applications: Array<{ bundleId: string }>,
): Promise<Array<{ appId: string; displayName: string }>> {
  return Promise.all(
    applications.map(async ({ bundleId }) => {
      let resolved: { appId: string; name: string } | null;
      try {
        resolved = await appStoreClient.resolveApp(credentials, bundleId);
      } catch (error) {
        if (error instanceof AppStoreApiError && error.status === 401) {
          throw new AppStoreConnectError(403, APP_STORE_KEY_REJECTED);
        }
        throw error;
      }
      if (!resolved) {
        throw new AppStoreConnectError(
          404,
          `The key cannot see ${bundleId}. Check the app exists and the key's role allows it.`,
        );
      }
      return { appId: resolved.appId, displayName: resolved.name };
    }),
  );
}

/** Rotation has only app ids to work with, so it checks visibility directly. */
async function assertAppsVisible(credentials: AppStoreCredentials, appIds: string[]): Promise<void> {
  await Promise.all(
    appIds.map(async (appId) => {
      let visible: boolean;
      try {
        visible = await appStoreClient.appIsVisible(credentials, appId);
      } catch (error) {
        if (error instanceof AppStoreApiError && error.status === 401) {
          throw new AppStoreConnectError(403, APP_STORE_KEY_REJECTED);
        }
        throw error;
      }
      if (!visible) {
        throw new AppStoreConnectError(
          404,
          `The key cannot see app ${appId}. Check the app exists and the key's role allows it.`,
        );
      }
    }),
  );
}

/**
 * ExternalSource.name is globally unique and derived deterministically, and disconnect only flips
 * isActive — so a plain create() would hit P2002 for any app that was ever connected before.
 * Reactivating in place is what lets a disconnected app be re-added, possibly to a different desk.
 */
export async function reactivateOrCreateSources(
  tx: Pick<typeof db, 'externalSource'>,
  params: {
    workspaceId: string;
    channelId: string;
    boardId: string;
    ownerUserId: string;
    encryptedCredentials: string;
    applications: Array<{ appId: string; displayName: string }>;
  },
): Promise<{ created: number; reactivated: number }> {
  const records = buildAppStoreSourceRecords(params);
  let created = 0;
  let reactivated = 0;

  for (const record of records) {
    const existing = await tx.externalSource.findUnique({
      where: { name: record.name },
      select: { id: true, isActive: true },
    });

    if (!existing) {
      await tx.externalSource.create({ data: record, select: { id: true } });
      created += 1;
      continue;
    }
    if (existing.isActive) {
      throw new AppStoreConnectError(
        409,
        `${record.displayName} is already connected in this workspace.`,
      );
    }
    await tx.externalSource.update({
      where: { id: existing.id },
      data: {
        isActive: true,
        credentials: record.credentials,
        channelId: record.channelId,
        boardId: record.boardId,
        // Reset, or the first sync after a long dormancy re-scans the whole gap.
        lastSyncCursor: record.lastSyncCursor,
      },
    });
    reactivated += 1;
  }

  return { created, reactivated };
}

/** The refusal for an error a route caught: its own (a ContractError), the App Store error's, or a 500 with `fallback`. */
function appStoreRefusal(error: unknown, fallback: string): ContractError {
  if (error instanceof ContractError) return error;
  if (error instanceof AppStoreConnectError) return new ContractError(error.status, { error: error.message });
  if (error instanceof AppStoreApiError) {
    // Apple's 401 is remapped, or the dashboard logs the user out over a bad key.
    const status = error.status === 401 ? 403 : error.status;
    return new ContractError(status >= 400 && status < 500 ? status : 502, { error: error.detail });
  }
  logger.error(`${TAG} ${fallback}`, { error });
  return new ContractError(500, { error: fallback });
}

export const connectAppStoreDesk = controller(api.integrations.socialMedia.appStoreConnect, async (input, reply) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      const userId = input.user!.id;
      const form = connectSchema.parse(input.body);

      const [project, board, group, duplicateName] = await Promise.all([
        db.project.findFirst({
          where: { id: form.projectId, workspaceId },
          select: { id: true },
        }),
        db.board.findFirst({
          where: { id: form.boardId, projectId: form.projectId, workspaceId },
          select: { id: true },
        }),
        // No FK backs this, so an unchecked id is stored happily and tickets never auto-assign.
        form.assigneeUserGroupId
          ? db.userGroup.findFirst({
              where: { id: form.assigneeUserGroupId, workspaceId, isActive: true },
              select: { id: true },
            })
          : null,
        db.channel.findFirst({
          where: { name: form.channelName, workspaceId },
          select: { id: true },
        }),
      ]);
      if (!project) throw new AppStoreConnectError(404, 'Project not found');
      if (!board) throw new AppStoreConnectError(404, 'Board not found in this project');
      if (form.assigneeUserGroupId && !group) {
        throw new AppStoreConnectError(404, 'Assignee group not found');
      }
      if (duplicateName) throw new AppStoreConnectError(409, 'A channel with that name exists');

      const credentials: AppStoreCredentials = {
        keyId: form.keyId,
        privateKey: form.privateKey,
      };
      const applications = await resolveApplications(credentials, form.applications);
      const encryptedCredentials = encrypt(JSON.stringify(credentials));
      const now = new Date();

      const channelId = await db.$transaction(async (tx) => {
    // Slack Connect: the channel is a shareable entity → its own connectId + a private connect_group row.
    const connectId = newConnectId();
    const channel = await tx.channel.create({
      data: {
        name: form.channelName,
        description: `App Store reviews for ${applications.length} application${
              applications.length === 1 ? '' : 's'
            }`,
        type: ChannelType.SOCIAL_MEDIA,
        scopeType: ChannelScopeType.DEFAULT,
        visibility: form.visibility.toUpperCase() as ChannelVisibility,
        createdBy: userId,
        projectId: form.projectId,
        workspaceId,
        participantCount: 1,
        lastActivityAt: now,
        connectId,
      },
    });
    await createConnectGroupForEntity(tx, {
      entityType: ConnectEntityType.CHANNEL,
      entityId: channel.id,
      hostWorkspaceId: workspaceId,
      connectId,
    });
    await tx.channelParticipant.create({
      data: { workspaceId, channelId: channel.id, userId, role: ChannelRole.ADMIN },
    });
    await tx.channelUserStatus.create({
      data: { workspaceId, channelId: channel.id, userId, updatedAt: now },
    });
    await tx.channelStats.create({
      data: { workspaceId, channelId: channel.id, participantCount: 1, lastActivityAt: now },
    });
    await tx.emailChannelPreference.create({
      data: {
        channelId: channel.id,
        workspaceId,
        ownerUserId: userId,
        assigneeUserGroupId: form.assigneeUserGroupId,
        boardId: form.boardId,
        deskType: DeskType.SOCIAL_MEDIA,
        emailMergeMode: EmailMergeMode.DISABLED,
      },
    });

    const mappingBoards = await tx.board.findMany({
      where: { projectId: form.projectId, boardType: { not: BoardType.RELEASE } },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (mappingBoards.length > 0) {
      await tx.channelBoardMapping.createMany({
        data: mappingBoards.map((b, index) => ({
          channelId: channel.id,
          boardId: b.id,
          workspaceId,
          isDefault: form.boardId ? b.id === form.boardId : index === 0,
          createdBy: userId,
          createdAt: now,
          updatedAt: now,
        })),
        skipDuplicates: true,
      });
    }
    // Inside the transaction on purpose: a source that is already connected elsewhere throws
    // 409 here, and outside it that would leave an orphan channel holding the requested name,
    // so the user's retry would fail with "a channel with that name exists".
    await reactivateOrCreateSources(tx, {
      workspaceId,
      channelId: channel.id,
      boardId: form.boardId,
      ownerUserId: userId,
      encryptedCredentials,
      applications,
    });
    return channel.id;
  });

      reply.status(201);
      return { channelId };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof z.ZodError) {
        throw new ContractError(400, { error: error.issues[0]?.message ?? 'Invalid request' });
      }
      throw appStoreRefusal(error, 'Failed to connect App Store desk');
    }
  });

export const addAppStoreApps = controller(api.integrations.socialMedia.appStoreAddApps, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

      const form = z.object({ applications: applicationsSchema }).parse(input.body);
      const existing = await db.externalSource.findFirst({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.APP_STORE,
        },
        select: { credentials: true, boardId: true, ownerUserId: true },
      });
      if (!existing) throw new AppStoreConnectError(404, 'App Store desk not found');
      if (!existing.credentials) {
        throw new AppStoreConnectError(
          400,
          'The App Store Connect key was deleted when this desk was disconnected. ' +
            'Use "Replace key" to paste a new one first.',
        );
      }

      const credentials = appStoreClient.decryptCredentials(existing.credentials);
      const applications = await resolveApplications(credentials, form.applications);
      // Atomic like connect: a 409 on the Nth app must not leave the first N-1 committed.
      const result = await db.$transaction((tx) =>
        reactivateOrCreateSources(tx, {
          workspaceId,
          channelId: input.params.channelId,
          boardId: existing.boardId ?? '',
          ownerUserId: existing.ownerUserId ?? input.user!.id,
          encryptedCredentials: existing.credentials,
          applications,
        }));

      return { added: result.created + result.reactivated, ...result };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof z.ZodError) {
        throw new ContractError(400, { error: error.issues[0]?.message ?? 'Invalid request' });
      }
      throw appStoreRefusal(error, 'Failed to add App Store apps');
    }
  });

/** Disconnects or reconnects one App Store app of the desk (desk owner or a channel admin). */
async function setAppConnection(
  input: HandlerInput<typeof api.integrations.socialMedia.appStoreAppDisconnect | typeof api.integrations.socialMedia.appStoreAppReconnect, Record<never, never>>,
  isActive: boolean,
): Promise<{ isActive: boolean }> {
  try {
    const workspaceId = input.user!.workspaceId!;
    await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

    if (isActive) {
      const source = await db.externalSource.findFirst({
        where: {
          id: input.params.sourceId,
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.APP_STORE,
        },
        select: { credentials: true },
      });
      if (!source) throw new AppStoreConnectError(404, 'App Store app not found');
      // Disconnect destroys the .p8, so reactivating without one can never sync.
      if (!source.credentials) {
        throw new AppStoreConnectError(
          409,
          'The App Store Connect key was deleted when this desk was disconnected. ' +
            'Use "Replace key" to paste a new one before reconnecting apps.',
        );
      }
    }

    const result = await db.externalSource.updateMany({
      where: {
        id: input.params.sourceId,
        channelId: input.params.channelId,
        workspaceId,
        sourceType: ExternalSourcePlatform.APP_STORE,
      },
      // Re-enabling after dormancy must not replay the whole gap as "new" reviews.
      data: isActive ? { isActive, lastSyncCursor: new Date().toISOString() } : { isActive },
    });
    if (result.count === 0) throw new AppStoreConnectError(404, 'App Store app not found');

    return { isActive };
  } catch (error) {
    throw appStoreRefusal(error, 'Failed to update App Store app');
  }
}

export const disconnectAppStoreApp = controller(api.integrations.socialMedia.appStoreAppDisconnect, async (input) => {
  return setAppConnection(input, false);
});

export const reconnectAppStoreApp = controller(api.integrations.socialMedia.appStoreAppReconnect, async (input) => {
  return setAppConnection(input, true);
});

/** Replaces Play's "Reauthorize" redirect: Apple keys are rotated by pasting a new one. */
export const replaceAppStoreCredentials = controller(api.integrations.socialMedia.appStoreCredentials, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

      const credentials = credentialsSchema.parse(input.body);
      const sources = await db.externalSource.findMany({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.APP_STORE,
        },
        select: { id: true, externalIdentifier: true },
      });
      if (sources.length === 0) throw new AppStoreConnectError(404, 'App Store desk not found');

      // Prove the new key can still see every app before storing it.
      const appIds = sources
        .map((source) => source.externalIdentifier)
        .filter((appId): appId is string => Boolean(appId));
      await assertAppsVisible(credentials, appIds);

      await db.externalSource.updateMany({
        where: { id: { in: sources.map((source) => source.id) } },
        data: { credentials: encrypt(JSON.stringify(credentials)) },
      });
      sources.forEach((source) => appStoreClient.forgetToken(source.id));

      return { updated: sources.length };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof z.ZodError) {
        throw new ContractError(400, { error: error.issues[0]?.message ?? 'Invalid request' });
      }
      throw appStoreRefusal(error, 'Failed to rotate App Store credentials');
    }
  });

