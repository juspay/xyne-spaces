import { transaction } from '../base';
import { db } from '@/database/client';
import { newConnectId, createConnectGroupForEntity, ConnectEntityType } from '@/database/connectGroup';
import {
  buildLinkedInSourceRecords,
  type LinkedInCredentials,
} from '@/integrations/adapters/social-media/linkedin/sourceRecords';
import type { LinkedInOrganization } from '@/integrations/adapters/social-media/linkedin/client';
import { logger } from '@/utils/logger';
import {
  BoardType,
  ChannelType,
  ChannelScopeType,
  ChannelVisibility,
  ChannelRole,
  DeskType,
  EmailMergeMode,
} from '@xyne/shared';

export interface LinkedInDeskSetup {
  userId: string;
  workspaceId: string;
  channelName: string;
  projectId: string;
  boardId?: string;
  assigneeUserGroupId?: string;
  visibility: 'PUBLIC' | 'PRIVATE';
}

export function createLinkedInDeskTx(
  state: LinkedInDeskSetup,
  credentials: Omit<LinkedInCredentials, 'organizationUrn'>,
  organizations: LinkedInOrganization[],
  now: Date,
) {
  return transaction(
    ['Board', 'Channel', 'ChannelBoardMapping', 'ChannelParticipant', 'ChannelStats', 'ChannelUserStatus', 'EmailChannelPreference', 'ExternalSource', 'ConnectGroup'],
    'getLinkedInOauthCallback: channel, participant, status, preference, board-mapping and external-source rows must commit atomically; tx is not ACL-wrapped',
    db,
    async (tx) => {
      // Slack Connect: the channel is a shareable entity → its own connectId + a private connect_group row.
      const connectId = newConnectId();
      const channel = await tx.channel.create({
        data: {
          name: state.channelName,
          type: ChannelType.SOCIAL_MEDIA,
          scopeType: ChannelScopeType.DEFAULT,
          visibility: state.visibility === 'PUBLIC' ? ChannelVisibility.PUBLIC : ChannelVisibility.PRIVATE,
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
      let defaultBoardId = state.boardId;
      if (mappingBoards.length > 0) {
        defaultBoardId =
          state.boardId && mappingBoards.some((b) => b.id === state.boardId) ? state.boardId : mappingBoards[0].id;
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

      // LinkedIn sources always carry a board: the requested one, else the desk's default.
      if (!defaultBoardId) throw new Error(`Project ${state.projectId} has no board for a LinkedIn desk`);
      await tx.externalSource.createMany({
        data: buildLinkedInSourceRecords({
          workspaceId: state.workspaceId,
          channelId: channel.id,
          boardId: defaultBoardId,
          ownerUserId: state.userId,
          credentials,
          organizations,
        }),
      });
      return { channelId: channel.id };
    },
  );
}

// Adds further LinkedIn Pages to an already-existing channel. Does NOT create a new Channel row.
export function addLinkedInSourcesToChannelTx(
  channelId: string,
  workspaceId: string,
  userId: string,
  boardId: string | undefined,
  credentials: Omit<LinkedInCredentials, 'organizationUrn'>,
  organizations: LinkedInOrganization[],
) {
  return transaction(
    ['ChannelBoardMapping', 'ExternalSource'],
    'addLinkedInSourcesToChannel: create ExternalSource rows for additional Pages on existing channel; tx is not ACL-wrapped',
    db,
    async (tx) => {
      const sourceBoardId =
        boardId ??
        (await tx.channelBoardMapping.findFirst({ where: { channelId, isDefault: true }, select: { boardId: true } }))?.boardId;
      if (!sourceBoardId) throw new Error(`Channel ${channelId} has no board for LinkedIn sources`);
      await tx.externalSource.createMany({
        data: buildLinkedInSourceRecords({ workspaceId, channelId, boardId: sourceBoardId, ownerUserId: userId, credentials, organizations }),
      });
      return { channelId };
    },
  );
}
