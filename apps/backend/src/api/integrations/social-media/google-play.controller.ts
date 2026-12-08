/**
 * Typed routes (integrations/routes/social-media/google-play.ts before): no req/res, same answers.

 */
import { Prisma } from '@prisma/client';
import { api, ANDROID_PACKAGE_NAME_PATTERN, ChannelType } from '@xyne/shared';
import { z } from 'zod';
import { db } from '@/database/client';
import { encrypt } from '@/services/encryptionService';
import { logger } from '@/utils/logger';
import { ExternalSourcePlatform } from '@/integrations/core/types';
import {
  googlePlayClient,
  parseServiceAccountKey,
  readSourceCredentials,
  toGooglePlayErrorResponse,
  type GooglePlayCredentials,
} from '@/integrations/adapters/social-media/google-play/client';
import { buildGooglePlaySourceRecords } from '@/integrations/adapters/social-media/google-play/sourceRecords';
import { authorizeSocialMediaManager } from '@/integrations/routes/social-media/access';
import { ContractError, controller } from '@/framework/api';
import { newConnectId } from '@/database/connectGroup';
import { ChannelScopeType } from '@xyne/shared';
import { ChannelVisibility } from '@xyne/shared';
import { createConnectGroupForEntity } from '@/database/connectGroup';
import { ConnectEntityType } from '@/database/connectGroup';
import { ChannelRole } from '@xyne/shared';
import { DeskType } from '@xyne/shared';
import { EmailMergeMode } from '@xyne/shared';
import { BoardType } from '@xyne/shared';
import type { GooglePlayConnectInput } from '@/bypassAcl/transactions/googlePlay';

const TAG = '[GooglePlayRoutes]';

class GooglePlayPackageValidationError extends Error {
  constructor(
    readonly packageName: string,
    readonly providerError: unknown,
  ) {
    super(`Google Play package validation failed for ${packageName}`);
  }
}

const serviceAccountKeySchema = z.object({
  serviceAccountKey: z.string().min(1),
});

const connectSchema = serviceAccountKeySchema.extend({
  channelName: z.string().trim().min(1).max(120),
  applications: z
    .array(
      z.object({
        packageName: z.string().trim().regex(ANDROID_PACKAGE_NAME_PATTERN),
        displayName: z.string().trim().min(1).max(120),
      })
    )
    .min(1)
    .max(20)
    .refine(
      (applications) =>
        new Set(applications.map((application) => application.packageName)).size ===
        applications.length,
      { message: 'Google Play package names must be unique' }
    ),
  projectId: z.string().min(1),
  boardId: z.string().min(1),
  assigneeUserGroupId: z.string().min(1).optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE', 'public', 'private']).default('PUBLIC'),
});

const addApplicationsSchema = z.object({
  applications: connectSchema.shape.applications,
});

async function validatePackages(
  credentials: GooglePlayCredentials,
  applications: Array<{ packageName: string }>,
): Promise<void> {
  await Promise.all(
    applications.map(async (application) => {
      try {
        await googlePlayClient.validatePackage(credentials, application.packageName);
      } catch (error) {
        throw new GooglePlayPackageValidationError(application.packageName, error);
      }
    }),
  );
}

/** A Google Play access error as its refusal (status and message), else undefined. */
function googlePlayAccessRefusal(
  error: unknown,
  credentials: GooglePlayCredentials | undefined,
): ContractError | undefined {
  const validationError = error instanceof GooglePlayPackageValidationError ? error : undefined;
  const mapped = toGooglePlayErrorResponse(validationError?.providerError ?? error, {
    clientEmail: credentials?.clientEmail,
    packageName: validationError?.packageName,
  });
  if (!mapped) return undefined;
  return new ContractError(mapped.status, { error: mapped.error });
}

export const connectGooglePlayDesk = controller(api.integrations.socialMedia.googlePlayConnect, async (input, reply) => {
    let credentials: GooglePlayCredentials | undefined;
    try {
      const parsed = connectSchema.safeParse(input.body);
      if (!parsed.success) {
        throw new ContractError(400, {
            error:
              'A service account key, valid applications, channel name, project and board are required',
          });
      }
      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      const form = parsed.data;

      const packageNames = form.applications.map((application) => application.packageName);
      const [project, board, group, existingSources, duplicateChannel] = await Promise.all([
        db.project.findFirst({
          where: { id: form.projectId, workspaceId },
          select: { id: true },
        }),
        db.board.findFirst({
          where: { id: form.boardId, projectId: form.projectId, workspaceId },
          select: { id: true },
        }),
        form.assigneeUserGroupId
          ? db.userGroup.findFirst({
              where: { id: form.assigneeUserGroupId, workspaceId, isActive: true },
              select: { id: true },
            })
          : null,
        db.externalSource.findMany({
          where: {
            workspaceId,
            sourceType: ExternalSourcePlatform.GOOGLE_PLAY,
            externalIdentifier: { in: packageNames },
          },
          select: { externalIdentifier: true, isActive: true },
        }),
        db.channel.findFirst({
          where: { workspaceId, name: form.channelName },
          select: { id: true },
        }),
      ]);
      if (!project || !board) {
        throw new ContractError(404, { error: 'Project or board not found' });
      }
      if (form.assigneeUserGroupId && !group) {
        throw new ContractError(404, { error: 'Assignee group not found' });
      }
      if (existingSources.length > 0) {
        const connectedPackages = existingSources
          .map((source) => source.externalIdentifier)
          .filter(Boolean)
          .join(', ');
        throw new ContractError(409, {
          error: `Google Play app already connected or disconnected in this workspace: ${connectedPackages}`,
        });
      }
      if (duplicateChannel) {
        throw new ContractError(409, { error: 'A channel with this display name already exists' });
      }

      credentials = parseServiceAccountKey(form.serviceAccountKey);
      await validatePackages(credentials, form.applications);
      const { channelId } = await postGooglePlayConnectTx(
        {
          userId,
          workspaceId,
          channelName: form.channelName,
          applications: form.applications,
          projectId: form.projectId,
          boardId: form.boardId,
          assigneeUserGroupId: form.assigneeUserGroupId,
          visibility: form.visibility.toUpperCase() as 'PUBLIC' | 'PRIVATE',
        },
        encrypt(JSON.stringify(credentials)),
        new Date(),
      );
      reply.status(201);
      return { channelId };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ContractError(409, { error: 'One or more Google Play apps are already connected' });
      }
      const accessRefusal = googlePlayAccessRefusal(error, credentials);
      if (accessRefusal) throw accessRefusal;
      logger.error(`${TAG} Failed to connect Google Play desk`, { error });
      throw new ContractError(500, { error: 'Failed to connect Google Play desk' });
    }
  });

export const addGooglePlayApps = controller(api.integrations.socialMedia.googlePlayAddApps, async (input, reply) => {
    let credentials: GooglePlayCredentials | undefined;
    try {
      const parsed = addApplicationsSchema.safeParse(input.body);
      if (!parsed.success) {
        throw new ContractError(400, { error: 'Valid Google Play applications are required' });
      }

      const userId = input.user!.id;
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, userId, workspaceId);

      const [channel, preference, credentialSource] = await Promise.all([
        db.channel.findFirst({
          where: {
            id: input.params.channelId,
            workspaceId,
            type: ChannelType.SOCIAL_MEDIA,
          },
          select: {
            id: true,
          },
        }),
        db.emailChannelPreference.findUnique({
          where: { channelId: input.params.channelId },
          select: {
            boardId: true,
          },
        }),
        db.externalSource.findFirst({
          where: {
            channelId: input.params.channelId,
            workspaceId,
            sourceType: ExternalSourcePlatform.GOOGLE_PLAY,
          },
          select: {
            credentials: true,
            ownerUserId: true,
          },
          orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
        }),
      ]);
      if (!channel || !preference?.boardId || !credentialSource) {
        throw new ContractError(404, { error: 'Social media desk configuration not found' });
      }
      const mappedBoard = await db.board.findUnique({
        where: { id: preference.boardId },
        select: { projectId: true },
      });
      if (!mappedBoard?.projectId) {
        throw new ContractError(404, { error: 'Social media desk configuration not found' });
      }

      const packageNames = parsed.data.applications.map((application) => application.packageName);
      const existingSources = await db.externalSource.findMany({
        where: {
          workspaceId,
          sourceType: ExternalSourcePlatform.GOOGLE_PLAY,
          externalIdentifier: { in: packageNames },
        },
        select: { externalIdentifier: true },
      });
      if (existingSources.length > 0) {
        const connectedPackages = existingSources
          .map((source) => source.externalIdentifier)
          .filter(Boolean)
          .join(', ');
        throw new ContractError(409, {
          error: `Google Play app already connected or disconnected in this workspace: ${connectedPackages}`,
        });
      }

      credentials = readSourceCredentials(credentialSource);
      await validatePackages(credentials, parsed.data.applications);

      const sourceRecords = buildGooglePlaySourceRecords({
        workspaceId,
        channelId: channel.id,
        boardId: preference.boardId,
        ownerUserId: credentialSource.ownerUserId ?? userId,
        encryptedCredentials: credentialSource.credentials,
        applications: parsed.data.applications,
      });
      const sources = await db.$transaction(
        sourceRecords.map((data) =>
          db.externalSource.create({
            data,
            select: { id: true },
          })
        )
      );

      reply.status(201);
      return {
        added: sources.length,
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ContractError(409, { error: 'One or more Google Play apps are already connected' });
      }

      const accessRefusal = googlePlayAccessRefusal(error, credentials);
      if (accessRefusal) throw accessRefusal;

      logger.error(`${TAG} Failed to add Google Play applications`, {
        channelId: input.params.channelId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to add Google Play applications' });
    }
  });

export const replaceGooglePlayCredentials = controller(api.integrations.socialMedia.googlePlayCredentials, async (input) => {
    let credentials: GooglePlayCredentials | undefined;
    try {
      const parsed = serviceAccountKeySchema.safeParse(input.body);
      if (!parsed.success) {
        throw new ContractError(400, { error: 'A service account key is required' });
      }

      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

      credentials = parseServiceAccountKey(parsed.data.serviceAccountKey);
      const sources = await db.externalSource.findMany({
        where: {
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.GOOGLE_PLAY,
        },
        select: { id: true, externalIdentifier: true, isActive: true },
      });
      if (sources.length === 0) {
        throw new ContractError(404, { error: 'Google Play desk not found' });
      }

      // Disconnected apps may have lost Play access for good; checking them would make the key
      // impossible to replace. The key is still written to them so per-app reconnect works.
      const reactivateAll = sources.every((source) => !source.isActive);
      await validatePackages(
        credentials,
        sources.flatMap((source) =>
          source.externalIdentifier && (reactivateAll || source.isActive)
            ? [{ packageName: source.externalIdentifier }]
            : []
        ),
      );
      await db.externalSource.updateMany({
        where: { id: { in: sources.map((source) => source.id) } },
        data: {
          credentials: encrypt(JSON.stringify(credentials)),
          ...(reactivateAll && { isActive: true }),
        },
      });
      return { updated: sources.length };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const accessRefusal = googlePlayAccessRefusal(error, credentials);
      if (accessRefusal) throw accessRefusal;
      logger.error(`${TAG} Failed to replace Google Play credentials`, {
        channelId: input.params.channelId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to replace Google Play credentials' });
    }
  });

export const disconnectGooglePlayApp = controller(api.integrations.socialMedia.googlePlayAppDisconnect, async (input) => {
    try {
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

      const result = await db.externalSource.updateMany({
        where: {
          id: input.params.sourceId,
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.GOOGLE_PLAY,
        },
        data: { isActive: false },
      });
      if (result.count === 0) {
        throw new ContractError(404, { error: 'Google Play app not found' });
      }
      return { message: 'Google Play app disconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error(`${TAG} Failed to disconnect Google Play app`, {
        channelId: input.params.channelId,
        sourceId: input.params.sourceId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to disconnect Google Play app' });
    }
  });

export const reconnectGooglePlayApp = controller(api.integrations.socialMedia.googlePlayAppReconnect, async (input) => {
    let credentials: GooglePlayCredentials | undefined;
    try {
      const workspaceId = input.user!.workspaceId!;
      await authorizeSocialMediaManager(input.params.channelId, input.user!.id, workspaceId);

      const source = await db.externalSource.findFirst({
        where: {
          id: input.params.sourceId,
          channelId: input.params.channelId,
          workspaceId,
          sourceType: ExternalSourcePlatform.GOOGLE_PLAY,
        },
        select: {
          id: true,
          credentials: true,
          externalIdentifier: true,
        },
      });
      if (!source?.externalIdentifier) {
        throw new ContractError(404, { error: 'Google Play app not found' });
      }

      credentials = readSourceCredentials(source);
      await googlePlayClient.validatePackage(credentials, source.externalIdentifier);
      await db.externalSource.update({
        where: { id: source.id },
        data: { isActive: true },
      });
      return { message: 'Google Play app reconnected' };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      const accessRefusal = googlePlayAccessRefusal(error, credentials);
      if (accessRefusal) throw accessRefusal;
      logger.error(`${TAG} Failed to reconnect Google Play app`, {
        channelId: input.params.channelId,
        sourceId: input.params.sourceId,
        error,
      });
      throw new ContractError(500, { error: 'Failed to reconnect Google Play app' });
    }
  });

function postGooglePlayConnectTx(state: GooglePlayConnectInput & { userId: string; workspaceId: string }, encryptedCredentials: string, now: Date) {
  return db.$transaction(async (tx) => {
    // Slack Connect: the channel is a shareable entity → its own connectId + a private connect_group row.
    const connectId = newConnectId();
    const channel = await tx.channel.create({
      data: {
        name: state.channelName,
        description: `Google Play reviews for ${state.applications.length} application${
            state.applications.length === 1 ? '' : 's'
          }`,
        type: ChannelType.SOCIAL_MEDIA,
        scopeType: ChannelScopeType.DEFAULT,
        visibility: state.visibility as ChannelVisibility,
        createdBy: state.userId,
        projectId: state.projectId,
        workspaceId: state.workspaceId,
        participantCount: 1,
        lastActivityAt: now,
        connectId,
      },
    });
    await createConnectGroupForEntity(tx, {
      entityType: ConnectEntityType.CHANNEL,
      entityId: channel.id,
      hostWorkspaceId: state.workspaceId,
      connectId,
    });
    await tx.channelParticipant.create({
      data: {
        workspaceId: state.workspaceId,
        channelId: channel.id,
        userId: state.userId,
        role: ChannelRole.ADMIN,
      },
    });
    await tx.channelUserStatus.create({
      data: {
        workspaceId: state.workspaceId,
        channelId: channel.id,
        userId: state.userId,
        updatedAt: now,
      },
    });
    await tx.channelStats.create({
      data: {
        workspaceId: state.workspaceId,
        channelId: channel.id,
        participantCount: 1,
        lastActivityAt: now,
      },
    });
    await tx.emailChannelPreference.create({
      data: {
        channelId: channel.id,
        workspaceId: state.workspaceId,
        ownerUserId: state.userId,
        assigneeUserGroupId: state.assigneeUserGroupId,
        boardId: state.boardId,
        deskType: DeskType.SOCIAL_MEDIA,
        emailMergeMode: EmailMergeMode.DISABLED,
      },
    });

    // Dual-write: mirror the channel→project board set into ChannelBoardMapping
    // so downstream consumers never need to read channel.projectId.
    const mappingBoards = await tx.board.findMany({
      where: { projectId: state.projectId, boardType: { not: BoardType.RELEASE } },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (mappingBoards.length > 0) {
      // Resolve the default board: honour the requested boardId only when it
      // actually belongs to this project's board set, otherwise fall back to
      // the oldest board. Without this guard a requested boardId outside the
      // project yields a mapping set with NO default row.
      const defaultBoardId =
        state.boardId && mappingBoards.some((b) => b.id === state.boardId)
          ? state.boardId
          : mappingBoards[0].id;
      if (state.boardId && state.boardId !== defaultBoardId) {
        logger.warn(
          `[CBM_DEFAULT] Requested boardId ${state.boardId} is not in project ${state.projectId} for channel ${channel.id}; ` +
            `defaulting to oldest board ${defaultBoardId}.`,
        );
      }
      await tx.channelBoardMapping.createMany({
        data: mappingBoards.map((b) => ({
          channelId: channel.id,
          boardId: b.id,
          workspaceId: state.workspaceId,
          isDefault: b.id === defaultBoardId,
          createdBy: state.userId,
          createdAt: now,
          updatedAt: now,
        })),
        skipDuplicates: true,
      });
    }

    const sourceRecords = buildGooglePlaySourceRecords({
      workspaceId: state.workspaceId,
      channelId: channel.id,
      boardId: state.boardId,
      ownerUserId: state.userId,
      encryptedCredentials,
      applications: state.applications,
    });
    await Promise.all(
      sourceRecords.map((data) =>
        tx.externalSource.create({
          data,
          select: { id: true },
        })
      )
    );
    return { channelId: channel.id };
  });
}
