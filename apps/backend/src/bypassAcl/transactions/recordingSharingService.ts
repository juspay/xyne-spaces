import { RecordingSharingService, RecordingSharingActor, asMetadata, RecordingSharingError, RecordingShareTarget, RECORDING_SHARE_INTENT, asSharePost, targetData, targetWhere, canvasRoleFor } from '@/services/recordingSharingService';
import { shareEntityTypeFor } from '@/utils/callTypeUtils';
import { EntityUserAccess, MessageType, ConversationParticipation, CallVisibility, CanvasRole, CanvasVisibility, type GrantableEntityUserAccess } from '@xyne/shared';
import { initialMessageMdTemplate, joinTextTemplate, repliesMdAddReplierTemplate } from '@xyne/spec';
import { type UnreadableString } from '@xyne/spec';
import { randomUUID } from 'node:crypto';
import { Prisma, EntityAccess } from '@prisma/client';
import type { RecordingAccessActivity } from '@/services/recordingSharingNotificationService';
import { logger } from '@/utils/logger';
import { transaction, type TableName } from '../base';
import { callShareService, type CallAccessLevel } from '@/services/callShareService';
import { db } from '@/database/client';
import { resolveCanvasConnectId } from '@/database/connectGroup';
import { repositories } from '@/database/repositories';
import { isRecording } from '@/utils/callTypeUtils';
import { sanitizeMessageContent } from '@/utils/contentUtils';
import type { LoadedRecording, SharePost, AccessChange, RecordingShareIntent } from '@/services/recordingSharingService';
import type { DbTx } from '@/database/db';
import { composeSafe } from '@/services/encryption/sealedBuilder';

/** A recording's sealed title, trimmed, as a message content (`fallback` when it is empty). */
async function composeTitle(title: UnreadableString | null, fallback: string, workspaceId: string): Promise<UnreadableString> {
  const result = await composeSafe(
    { template: joinTextTemplate, inputs: { parts: [{ sealed: title, steps: ['trim'], fallback }] } },
    { workspaceId },
  );
  if (result.unchanged) throw new Error('recording title: compose returned unchanged without a current value');
  return result.value;
}

/**
 * Relocated from services/recordingSharingService.ts's runTransaction: serializable transaction,
 * retried on a write conflict (P2034). Deliberately NOT exported — only the named operations in
 * this file may use it, each passing its own tables and reason.
 */
async function runTransaction<T>(
  tables: TableName[],
  reason: string,
  operation: (tx: DbTx) => Promise<T>,
): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await transaction(tables, reason, db, operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      const isWriteConflict = (error as { code?: string } | null)?.code === 'P2034';
      if (!isWriteConflict || attempt === maxAttempts) throw error;
    }
  }
  throw new Error('Recording sharing transaction retry limit exceeded');
}

export function setVisibilityTx(self: RecordingSharingService, callId: string, actor: RecordingSharingActor, visibility: CallVisibility) {
  return runTransaction(['Call', 'Canvas', 'ChannelParticipant', 'EntityAccess', 'UserGroupMapping'], 'setVisibility: call visibility and linked canvas visibility must commit atomically; tx is not ACL-wrapped', async tx => {
    const recording = await loadManageableRecording(tx, callId, actor);
    self.assertRecordingOnly(recording, 'Link access');
    await tx.call.update({
      where: { id: recording.id },
      data: { visibility },
    });
    const canvasVisibility =
      visibility === CallVisibility.PUBLIC
        ? CanvasVisibility.PUBLIC
        : CanvasVisibility.PRIVATE;
    await tx.canvas.updateMany({
      where: { id: { in: self.getShareCanvasIds(recording) } },
      data: { visibility: canvasVisibility },
    });
  });
}

export function validateGrantTargetsTx(self: RecordingSharingService, callId: string, actor: RecordingSharingActor, targets: RecordingShareTarget[]) {
  return runTransaction(['Call', 'Channel', 'ChannelParticipant', 'EntityAccess', 'User', 'UserGroup', 'UserGroupMapping'], 'grant: pre-validation load and target checks must commit atomically; tx is not ACL-wrapped', async tx => {
    const recording = await loadManageableRecording(tx, callId, actor);
    await self.validateTargets(tx, recording, actor.workspaceId, targets);
  });
}

export function grantTx2(self: RecordingSharingService, callId: string, actor: RecordingSharingActor, targets: RecordingShareTarget[], access: GrantableEntityUserAccess, dmChannelIds: Map<string, string>, messageContent: string | undefined, post = true) {
  const dmChannelFor = async (userId: string): Promise<string> => {
    const cached = dmChannelIds.get(userId);
    if (cached) return cached;
    const channelId = await repositories.channels.findOrCreateDMChannel(
      actor.userId,
      [userId],
      repositories.channelParticipants,
      actor.workspaceId,
    );
    dmChannelIds.set(userId, channelId);
    return channelId;
  };
  return runTransaction(['Call', 'CanvasParticipant', 'Channel', 'ChannelParticipant', 'Conversation', 'ConversationParticipant', 'EntityAccess', 'Message', 'User', 'UserGroup', 'UserGroupMapping'], 'grant: share rows, canvas access sync and share post messages must commit atomically; tx is not ACL-wrapped', async tx => {
    // Anyone who can view a call may share it, but only as a viewer: handing out edit access, to
    // themselves included, or changing the access someone already has needs edit access.
    const recording = await loadManageableRecording(tx, callId, actor, 'edit', access === EntityUserAccess.EDIT);
    await self.validateTargets(tx, recording, actor.workspaceId, targets);

    const shares: Array<{ id: string; target: RecordingShareTarget; access: string }> = [];
    const activities: RecordingAccessActivity[] = [];
    for (const target of targets) {
      const existing = await self.findShare(tx, recording, actor.workspaceId, target, RECORDING_SHARE_INTENT.DIRECT_SHARE);
      if (existing && existing.entityUserAccess !== EntityUserAccess.REVOKED && existing.entityUserAccess !== access) {
        await loadManageableRecording(tx, callId, actor, 'edit', true);
      }
      const change = await setAccess(self, tx, recording, actor.workspaceId, target, access, RECORDING_SHARE_INTENT.DIRECT_SHARE);
      shares.push({ id: change.share.id, target, access: change.share.entityUserAccess });
      if (target.type !== 'channel') {
        if (change.activated) {
          activities.push({ shareId: change.share.id, action: 'recording_shared' });
        } else if (change.levelChanged) {
          activities.push({ shareId: change.share.id, action: 'recording_access_changed' });
        }
      }

      // Post once for channel and user shares.
      if (
        post &&
        (target.type === 'channel' || target.type === 'user') &&
        !asSharePost(change.share.metadata)
      ) {
        const channelId = target.type === 'channel' ? target.id : await dmChannelFor(target.id);
        const sharePost = await createRecordingPostMessage(tx, recording, actor, channelId, messageContent);
        await tx.entityAccess.update({
          where: { id: change.share.id },
          data: {
            metadata: {
              intent: RECORDING_SHARE_INTENT.DIRECT_SHARE,
              ...sharePost,
            } as Prisma.InputJsonValue,
          },
        });
      }
    }
    return { shares, activities };
  });
}

export function revokeTx(self: RecordingSharingService, callId: string, actor: RecordingSharingActor, targets: RecordingShareTarget[]): { shares: any; activities: any; } | PromiseLike<{ shares: any; activities: any; }> {
  return runTransaction(['Call', 'CanvasParticipant', 'ChannelParticipant', 'EntityAccess', 'UserGroupMapping'], 'revoke: share revocation and canvas access sync must commit atomically', async tx => {
    const isSelfRevoke =
      targets.length > 0 &&
      targets.every(target => target.type === 'user' && target.id === actor.userId);
    // Removing someone else needs edit access, on a call as on a recording: it also removes them
    // from the canvases, which only their owners and editors may do.
    const recording = isSelfRevoke
      ? await loadManageableRecording(tx, callId, actor, 'view')
      : await loadManageableRecording(tx, callId, actor, 'edit', true);
    const shares: Array<{ id: string; target: RecordingShareTarget; access: string }> = [];
    const activities: RecordingAccessActivity[] = [];
    const uniqueTargets = [
      ...new Map(targets.map(target => [`${target.type}:${target.id}`, target])).values(),
    ];

    for (const target of uniqueTargets) {
      const existing = await self.findShare(
        tx,
        recording,
        actor.workspaceId,
        target,
        RECORDING_SHARE_INTENT.DIRECT_SHARE,
      );
      if (!existing) {
        logger.info('[RecordingSharingService] Revoke target had no direct-share row', {
          callId,
          target,
        });
        continue;
      }

      logger.info('[RecordingSharingService] Evaluating revoke target', {
        callId,
        target,
        currentAccess: existing.entityUserAccess,
      });

      // The share post stays: it only links to the recording, which checks access when opened.

      const wasActive = existing.entityUserAccess !== EntityUserAccess.REVOKED;
      const share = await tx.entityAccess.update({
        where: { id: existing.id },
        data: {
          entityUserAccess: EntityUserAccess.REVOKED,
          metadata: { intent: RECORDING_SHARE_INTENT.DIRECT_SHARE },
          updatedAt: new Date(),
        },
      });
      await syncCanvasAccess(self, tx, recording, actor.workspaceId, target);
      shares.push({ id: share.id, target, access: share.entityUserAccess });
      if (wasActive && target.type !== 'channel') {
        activities.push({ shareId: share.id, action: 'recording_access_revoked' });
      }
    }
    return { shares, activities };
  });
}

export function linkTicketTx(self: RecordingSharingService, callId: string, actor: RecordingSharingActor, ticketId: string) {
  return runTransaction(['Call', 'CanvasParticipant', 'Channel', 'ChannelParticipant', 'Conversation', 'ConversationParticipant', 'EntityAccess', 'Message', 'Ticket', 'UserGroupMapping'], 'linkTicket: ticket share, link message, participant rows and call metadata must commit atomically; tx is not ACL-wrapped', async tx => {
    const recording = await loadManageableRecording(tx, callId, actor);
    self.assertRecordingOnly(recording, 'Ticket linking');
    const metadata = asMetadata(recording.metadata);
    const existingTicketId = metadata['linkedTicketId'];
    const existingMessageId = metadata['linkedTicketMessageId'];
    if (typeof existingTicketId === 'string' || typeof existingMessageId === 'string') {
      throw new RecordingSharingError('Unlink the current ticket before linking another one', 409);
    }
    const ticket = await tx.ticket.findFirst({
      where: { id: ticketId, workspaceId: actor.workspaceId },
      select: { id: true, channelId: true, conversationId: true },
    });
    if (!ticket) throw new RecordingSharingError('Ticket not found', 404);

    const conversation = await tx.conversation.findFirst({
      where: {
        conversationId: ticket.conversationId,
        channelId: ticket.channelId,
        workspaceId: actor.workspaceId,
      },
    });
    if (!conversation) {
      throw new RecordingSharingError('Ticket conversation not found', 409);
    }
    const channel = await tx.channel.findFirst({
      where: { id: ticket.channelId, workspaceId: actor.workspaceId },
      select: { id: true },
    });
    if (!channel) throw new RecordingSharingError('Ticket channel not found', 409);

    const target: RecordingShareTarget = { type: 'channel', id: ticket.channelId };
    const ticketAccess = await setAccess(self, tx, recording, actor.workspaceId, target, EntityUserAccess.VIEW, RECORDING_SHARE_INTENT.TICKET_LINK);

    const messageId = randomUUID();
    const now = new Date();
    // Use the recording title as the anchor content; it is sealed, so the content is composed.
    const title = await composeTitle(recording.title, 'Untitled Recording', actor.workspaceId);
    const durationMs = recording.endedAt
      ? recording.endedAt.getTime() - recording.startedAt.getTime()
      : null;
    await tx.message.create({
      data: {
        messageId,
        conversationId: ticket.conversationId,
        workspaceId: actor.workspaceId,
        senderId: actor.userId,
        content: title,
        msgType: MessageType.USER,
        metadata: {
          messageSubtype: 'recording_ticket_link',
          callId: recording.externalId,
          ticketId,
          isRecordingMessage: true,
          operation: 'recording_ended',
          durationMs,
        },
      },
    });

    // replies_md is sealed: the replier is added by compose.
    const repliesMd = await composeSafe(
      { template: repliesMdAddReplierTemplate, inputs: { repliesMd: conversation.replies_md, replierId: actor.userId }, current: conversation.replies_md },
      { workspaceId: actor.workspaceId },
    );
    await tx.conversation.update({
      where: { conversationId: ticket.conversationId },
      data: {
        lastActivityAt: now,
        replyCount: { increment: 1 },
        ...(repliesMd.unchanged ? {} : { replies_md: repliesMd.value }),
      },
    });
    await tx.conversationParticipant.updateMany({
      where: { conversationId: ticket.conversationId },
      data: { lastReplyAt: now },
    });
    await tx.conversationParticipant.upsert({
      where: {
        conversationId_userId: {
          conversationId: ticket.conversationId,
          userId: actor.userId,
        },
      },
      create: {
        id: randomUUID(),
        workspaceId: actor.workspaceId,
        conversationId: ticket.conversationId,
        channelId: ticket.channelId,
        userId: actor.userId,
        participationType: ConversationParticipation.AUTHOR,
        isSubscribed: true,
        joinedAt: now,
        lastReadAt: now,
        lastReplyAt: now,
      },
      update: {
        participationType: ConversationParticipation.AUTHOR,
        isSubscribed: true,
        channelId: ticket.channelId,
        lastReadAt: now,
        lastReplyAt: now,
      },
    });

    await tx.entityAccess.update({
      where: { id: ticketAccess.share.id },
      data: {
        metadata: {
          intent: RECORDING_SHARE_INTENT.TICKET_LINK,
          ticketId,
          messageId,
        },
      },
    });

    await tx.call.update({
      where: { id: recording.id },
      data: {
        metadata: {
          ...metadata,
          linkedTicketId: ticketId,
          linkedTicketMessageId: messageId,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      linkedTicketId: ticketId,
      linkedTicketMessageId: messageId,
    };
  });
}

export function unlinkTicketTx(self: RecordingSharingService, callId: string, actor: RecordingSharingActor) {
  return runTransaction(['Call', 'CanvasParticipant', 'ChannelParticipant', 'EntityAccess', 'Ticket', 'UserGroupMapping'], 'unlinkTicket: linked ticket share and call metadata must commit atomically', async tx => {
    const recording = await loadManageableRecording(tx, callId, actor);
    self.assertRecordingOnly(recording, 'Ticket linking');
    await removeLinkedTicket(self, tx, recording, actor);
  });
}

  /** Creates the recording share conversation. */
export async function createRecordingPostMessage(tx: DbTx, recording: LoadedRecording, actor: RecordingSharingActor, channelId: string, messageContent?: string): Promise<SharePost> {
    const conversationId = randomUUID();
    const messageId = randomUUID();
    // Store the recording title as the anchor content; it is sealed, so the content is composed.
    const title = await composeTitle(
      recording.title,
      isRecording(recording) ? 'Untitled Recording' : 'Untitled Call',
      actor.workspaceId,
    );
    const durationMs = recording.endedAt
      ? recording.endedAt.getTime() - recording.startedAt.getTime()
      : null;
    const trimmedMessageContent = messageContent?.trim();
    const sanitizedMessageContent = trimmedMessageContent
      ? sanitizeMessageContent(trimmedMessageContent)
      : undefined;
    const now = new Date();
    const metadata = {
      callId: recording.externalId,
      durationMs,
      ...(isRecording(recording)
        ? {
            messageSubtype: 'recording_share_post',
            isRecordingMessage: true,
            operation: 'recording_ended',
          }
        : { messageSubtype: 'call_share_post', isCallShareMessage: true }),
      ...(sanitizedMessageContent ? { messageContent: sanitizedMessageContent } : {}),
    };

    // Store the initial message snapshot for conversation lists (composed: the content is sealed).
    const initialMessageMd = await composeSafe({ template: initialMessageMdTemplate, inputs: {
      messageId,
      conversationId,
      workspaceId: actor.workspaceId,
      senderId: actor.userId,
      content: title,
      msgType: MessageType.USER,
      hasAttachment: false,
      edited: false,
      isDeleted: false,
      showInChannel: false,
      visibleTo: null,
      createdAt: now.getTime(),
      metadata,
      nudgeCount: null,
      isSent: true,
      reactions_md: null,
      link_preview_md: null,
      childConversationId: null,
    } }, { workspaceId: actor.workspaceId });
    if (initialMessageMd.unchanged) throw new Error('initial_message_md: compose returned unchanged without a current value');

    await tx.conversation.create({
      data: {
        conversationId,
        channelId,
        workspaceId: actor.workspaceId,
        createdBy: actor.userId,
        initialMessageId: messageId,
        createdAt: now,
        lastActivityAt: now,
        initial_message_md: initialMessageMd.value,
      },
    });
    await tx.message.create({
      data: {
        messageId,
        conversationId,
        workspaceId: actor.workspaceId,
        senderId: actor.userId,
        content: title,
        msgType: MessageType.USER,
        createdAt: now,
        metadata,
      },
    });
    await tx.conversationParticipant.create({
      data: {
        id: randomUUID(),
        workspaceId: actor.workspaceId,
        conversationId,
        channelId,
        userId: actor.userId,
        participationType: ConversationParticipation.AUTHOR,
        isSubscribed: true,
        joinedAt: now,
        lastReadAt: now,
      },
    });

    return { channelId, conversationId, messageId };
  }

export async function removeLinkedTicket(self: RecordingSharingService, tx: DbTx, recording: LoadedRecording, actor: RecordingSharingActor, expectedChannelId?: string): Promise<{ share: EntityAccess; channelId: string }> {
    const metadata = asMetadata(recording.metadata);
    const linkedTicketId = metadata['linkedTicketId'];
    const linkedMessageId = metadata['linkedTicketMessageId'];
    if (typeof linkedTicketId !== 'string' || typeof linkedMessageId !== 'string') {
      throw new RecordingSharingError('Recording is not linked to a ticket', 409);
    }

    const ticket = await tx.ticket.findFirst({
      where: { id: linkedTicketId, workspaceId: actor.workspaceId },
      select: { channelId: true },
    });
    if (!ticket) throw new RecordingSharingError('Linked ticket not found', 409);
    if (expectedChannelId && ticket.channelId !== expectedChannelId) {
      throw new RecordingSharingError('Linked ticket channel does not match the removed access', 409);
    }

    const target: RecordingShareTarget = { type: 'channel', id: ticket.channelId };
    const existingShare = await self.findShare(
      tx,
      recording,
      actor.workspaceId,
      target,
      RECORDING_SHARE_INTENT.TICKET_LINK,
    );
    if (!existingShare) {
      throw new RecordingSharingError('Linked ticket access not found', 409);
    }

    logger.info('[RecordingSharingService] Removing linked ticket', {
      callId: recording.externalId,
      recordingId: recording.id,
      targetChannelId: ticket.channelId,
      linkedTicketId,
    });

    const revokedShare = await tx.entityAccess.update({
      where: { id: existingShare.id },
      data: {
        entityUserAccess: EntityUserAccess.REVOKED,
        updatedAt: new Date(),
      },
    });
    await syncCanvasAccess(self, tx, recording, actor.workspaceId, target);

    // The link message stays in the ticket, as a share post does: opening it checks access.
    const nextMetadata = { ...metadata };
    delete nextMetadata['linkedTicketId'];
    delete nextMetadata['linkedTicketMessageId'];
    await tx.call.update({
      where: { id: recording.id },
      data: { metadata: nextMetadata as Prisma.InputJsonValue },
    });

    return { share: revokedShare, channelId: ticket.channelId };
  }

export async function loadManageableRecording(tx: DbTx, callId: string, actor: RecordingSharingActor, required: CallAccessLevel = 'edit', strict = false): Promise<LoadedRecording> {
  const call = await tx.call.findUnique({
    where: { externalId: callId },
    select: {
      id: true,
      externalId: true,
      title: true,
      metadata: true,
      callType: true,
      channelId: true,
      workspaceId: true,
      createdByUserId: true,
      visibility: true,
      startedAt: true,
      endedAt: true,
    },
  });
  if (!call || (call.workspaceId !== null && call.workspaceId !== actor.workspaceId)) {
    throw new RecordingSharingError('Recording not found', 404);
  }
  if (call.createdByUserId === actor.userId) return call;

  const recording = isRecording(call);
  // Anyone who can view a call may share it; `strict` holds a call to `required` as well.
  const needed: CallAccessLevel = recording || strict ? required : 'view';
  if (await callShareService.hasAtLeast(call, actor.userId, actor.workspaceId, needed, tx)) {
    return call;
  }

  throw new RecordingSharingError(
    recording
      ? 'Only the recording owner or an editor can manage sharing'
      : strict
      ? 'Only the call owner or an editor can remove people or change their access'
      : 'Only people in this call, or people it is shared with, can share it',
    403,
  );
}

export async function setAccess(self: RecordingSharingService, tx: DbTx, recording: LoadedRecording, workspaceId: string, target: RecordingShareTarget, access: GrantableEntityUserAccess, intent: RecordingShareIntent): Promise<AccessChange> {
  const existing = await self.findShare(tx, recording, workspaceId, target, intent);
  const activated = !existing || existing.entityUserAccess === EntityUserAccess.REVOKED;
  const levelChanged = !!existing && !activated && existing.entityUserAccess !== access;
  const share = existing
    ? await tx.entityAccess.update({
        where: { id: existing.id },
        data: {
          entityUserAccess: access,
          ...(existing.entityUserAccess === EntityUserAccess.REVOKED
            ? { metadata: { intent } }
            : {}),
          updatedAt: new Date(),
        },
      })
    : await tx.entityAccess.create({
        data: {
          id: randomUUID(),
          workspaceId,
          shareableEntityType: shareEntityTypeFor(recording.callType),
          entityId: recording.id,
          entityUserAccess: access,
          metadata: { intent },
          updatedAt: new Date(),
          ...targetData(target),
        },
      });
  await syncCanvasAccess(self, tx, recording, workspaceId, target, levelChanged);
  return { share, activated, levelChanged };
}

export async function syncCanvasAccess(self: RecordingSharingService, tx: DbTx, recording: LoadedRecording, workspaceId: string, target: RecordingShareTarget, updateExisting = true): Promise<void> {
  const canvasIds = self.getShareCanvasIds(recording);
  if (canvasIds.length === 0) return;

  const targetFields =
    target.type === 'user'
      ? { userId: target.id }
      : target.type === 'user_group'
        ? { userGroupId: target.id }
        : { channelId: target.id };

  const liveGrants = await tx.entityAccess.findMany({
    where: {
      workspaceId,
      shareableEntityType: shareEntityTypeFor(recording.callType),
      entityId: recording.id,
      entityUserAccess: { not: EntityUserAccess.REVOKED },
      ...targetWhere(target),
    },
    select: { entityUserAccess: true },
  });

  if (liveGrants.length === 0) {
    await tx.canvasParticipant.deleteMany({
      where: { canvasId: { in: canvasIds }, ...targetFields },
    });
    return;
  }

  const role = canvasRoleFor(
    liveGrants.some(grant => grant.entityUserAccess === EntityUserAccess.EDIT)
      ? EntityUserAccess.EDIT
      : EntityUserAccess.VIEW,
  );

  for (const canvasId of canvasIds) {
    // A new view share leaves the access someone already has on the canvas alone: they may be an
    // editor from the call itself, and the sharer may be a viewer who cannot change it.
    if (!updateExisting && role === CanvasRole.VIEWER) {
      const current = await tx.canvasParticipant.findFirst({ where: { canvasId, ...targetFields }, select: { id: true } });
      if (current) continue;
    }
    const where =
      target.type === 'user'
        ? { canvasId_userId: { canvasId, userId: target.id } }
        : target.type === 'user_group'
          ? { canvasId_userGroupId: { canvasId, userGroupId: target.id } }
          : { canvasId_channelId: { canvasId, channelId: target.id } };
    // Slack Connect: stamp the canvas's connectId on the participant so it isn't NULL (which would
    // drop it once connect_query_enabled_canvas flips on). NULL when the canvas predates backfill —
    // matches the canvas row, which also still queries by canvasId.
    const connectId = await resolveCanvasConnectId(tx, canvasId);
    await tx.canvasParticipant.upsert({
      where,
      create: {
        id: randomUUID(),
        canvasId,
        workspaceId,
        role,
        ...targetFields,
        ...(connectId ? { canvasConnectId: connectId } : {}),
      },
      update: { role },
    });
  }
}
