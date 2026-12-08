import { type Prisma } from '@prisma/client';
import { CallStatus } from '@xyne/shared';
import { DatabaseClient } from '@/database/client';
import { repositories } from './index';
import { createThreadAnchorMessageTx } from '@/bypassAcl/transactions/noteTakerCallRepository';
import { handleParticipantLeaveTx } from '@/bypassAcl/transactions/noteTakerCallRepository';
import { handleRoomFinishedTx } from '@/bypassAcl/transactions/noteTakerCallRepository';
import { type ThreadAnchorRemoval } from '@/bypassAcl/transactions/noteTakerCallRepository';
import type { DbCall, DbTx } from '@/database/db';
import { MessageType } from '@xyne/shared';
import { AttachmentEntityType } from '@xyne/shared';
import { deleteMessageSearchRow } from '@/bypassAcl/searchIndexServices';

interface NoteTakerCallMetadata {
  notesCanvasId?: string;
  detailedSummaryCanvasId?: string;
  detailedSummaryReady?: boolean;
  detailedSummaryStatus?: 'pending' | 'ready' | 'failed';
  conversationId?: string;
  messageId?: string;
  channelId?: string;
}

/**
 * Persistence for NOTE_TAKER (HEADLESS / "Xyne Oats") calls.
 *
 * Deliberately separate from callRepository.createCallWithParticipantsAndMessage:
 * note-taker calls never live inside a channel and never create a message/
 * conversation. A headless room only contains its creator, so no
 * CallParticipant rows are needed.
 */
export class NoteTakerCallRepository {
  get db() {
    return DatabaseClient.getInstance();
  }

  /**
   * First join of a recording whose PENDING row /initiate wrote: flip it live.
   * Mirrors createCall's metadata so downstream readers see no difference.
   */
  async activatePendingCall(params: {
    call: DbCall;
    notesCanvasId: string;
    detailedSummaryCanvasId: string;
    now: Date;
  }): Promise<DbCall> {
    const { call, notesCanvasId, detailedSummaryCanvasId, now } = params;
    const metadata: NoteTakerCallMetadata = {
      notesCanvasId,
      detailedSummaryCanvasId,
      detailedSummaryReady: false,
      detailedSummaryStatus: 'pending',
    };
    return this.db.call.update({
      where: { id: call.id, status: CallStatus.PENDING },
      data: {
        status: CallStatus.ACTIVE,
        recordingParticipants: JSON.stringify([call.createdByUserId]),
        startedAt: now,
        lastActivityAt: now,
        metadata: {
          ...((call.metadata as Prisma.InputJsonObject | null) ?? {}),
          ...(metadata as Prisma.InputJsonObject),
        },
      },
    });
  }


  /**
   * Update the thread's single anchor message once a thread-linked recording
   * ends. No-op (returns false) for recordings that weren't started from a
   * thread (no conversationId/messageId on call.metadata).
   */
  async updateThreadMessageOnEnd(
    tx: DbTx,
    call: DbCall,
    endedAt: Date,
  ): Promise<boolean> {
    const metadata = (call.metadata as NoteTakerCallMetadata | null) ?? {};
    if (!metadata.conversationId || !metadata.messageId) return false;

    const durationMs = call.startedAt ? endedAt.getTime() - call.startedAt.getTime() : null;

    await tx.message.update({
      where: { messageId: metadata.messageId },
      data: {
        content: 'Recording ended',
        metadata: {
          isRecordingMessage: true,
          isHeadlessRecording: true,
          callId: call.externalId,
          operation: 'recording_ended',
          createdBy: call.createdByUserId,
          ...(durationMs !== null ? { durationMs } : {}),
        },
      },
    });

    await this.clearConversationRecordingState(tx, metadata.conversationId);

    return true;
  }

  /**
   * Clear conversation.callId so the channel row's live-recording indicator
   * turns off immediately, and drop the isHeadlessRecording metadata flag
   * stamped in createThreadAnchorMessage (merge-safe: only removes that key).
   */
  async clearConversationRecordingState(tx: DbTx, conversationId: string): Promise<void> {
    const conversation = await tx.conversation.findUnique({
      where: { conversationId },
      select: { metadata: true },
    });
    const conversationMetadata: Record<string, unknown> =
      conversation?.metadata && typeof conversation.metadata === 'object' && !Array.isArray(conversation.metadata)
        ? { ...(conversation.metadata as Record<string, unknown>) }
        : {};
    delete conversationMetadata.isHeadlessRecording;

    await tx.conversation.update({
      where: { conversationId },
      data: { callId: null, metadata: conversationMetadata as Prisma.InputJsonValue },
    });
  }

  /**
   * Owner deleted the recording. Thread-linked recordings keep their anchor ids on
   * call.metadata (conversationId/messageId), not on conversation.metadata.callId,
   * so the channel-flow cascade in CallController never finds them. Removes the
   * anchor message from the thread. Returns null (no throw) for recordings that
   * weren't started from a thread; otherwise reports whether the anchor was removed
   * and, if not, why (already gone, or the id no longer points at our bot anchor).
   */
  async markThreadAnchorDeleted(
    call: { externalId: string; metadata: Prisma.JsonValue | null },
  ): Promise<(ThreadAnchorRemoval & { conversationId: string; messageId: string }) | null> {
    const metadata = (call.metadata as NoteTakerCallMetadata | null) ?? {};
    if (!metadata.conversationId || !metadata.messageId) return null;

    const messageId = metadata.messageId;
    const conversationId = metadata.conversationId;
    const callExternalId = call.externalId;
    const result = await this.db.$transaction(async (tx): Promise<ThreadAnchorRemoval> => {
      // The id comes from call.metadata, so never trust it blindly: only remove the bot
      // anchor createThreadAnchorMessageTx wrote for this very recording. Anything else
      // — a user's message, another recording's anchor — is left alone.
      const anchor = await tx.message.findUnique({
        where: { messageId },
        select: { senderId: true, msgType: true, conversationId: true, metadata: true },
      });
      if (!anchor) {
        await this.clearConversationRecordingState(tx, conversationId);
        return { removed: false, reason: 'anchor_missing' };
      }
      const anchorMetadata =
        anchor.metadata && typeof anchor.metadata === 'object' && !Array.isArray(anchor.metadata)
          ? (anchor.metadata as Record<string, unknown>)
          : {};
      const isRecordingAnchor =
        anchor.senderId === 'system' &&
        anchor.msgType === MessageType.SYSTEM &&
        anchor.conversationId === conversationId &&
        anchorMetadata.isRecordingMessage === true &&
        anchorMetadata.isHeadlessRecording === true &&
        anchorMetadata.callId === callExternalId;
      if (!isRecordingAnchor) {
        await this.clearConversationRecordingState(tx, conversationId);
        return { removed: false, reason: 'not_recording_anchor' };
      }

      // Mirrors deleteConversationMessageTx + MessagesSideEffectHandler.onDelete.
      const reactions = await tx.reaction.findMany({ where: { messageId }, select: { reactionId: true } });
      const reactionIds = reactions.map(reaction => reaction.reactionId);
      await tx.messageAttachment.deleteMany({
        where: { entityId: messageId, entityType: AttachmentEntityType.CHAT },
      });
      await tx.reaction.deleteMany({ where: { messageId } });
      await tx.reactionCount.deleteMany({ where: { messageId } });
      await tx.activity.deleteMany({
        where: {
          OR: [
            { actionSource: 'message', actionSourceId: messageId },
            ...(reactionIds.length > 0 ? [{ actionSource: 'reaction', actionSourceId: { in: reactionIds } }] : []),
          ],
        },
      });
      await deleteMessageSearchRow(tx, messageId);
      await tx.message.deleteMany({ where: { messageId } });

      // createThreadAnchorMessage ran incrementReplyCount for the anchor: it bumped the
      // thread's replyCount and moved every participant's lastReplyAt to the anchor.
      // Roll both back to the latest reply that is still there.
      const conversation = await tx.conversation.findUnique({
        where: { conversationId },
        select: { initialMessageId: true, replyCount: true },
      });
      if (conversation) {
        const latestReply = await tx.message.findFirst({
          where: { conversationId, isDeleted: false, messageId: { not: conversation.initialMessageId } },
          select: { createdAt: true },
          orderBy: { createdAt: 'desc' },
        });
        await tx.conversation.update({
          where: { conversationId },
          data: { replyCount: Math.max(0, conversation.replyCount - 1) },
        });
        await tx.conversationParticipant.updateMany({
          where: { conversationId, lastReplyAt: { not: null } },
          data: { lastReplyAt: latestReply?.createdAt ?? null },
        });
      }

      await this.clearConversationRecordingState(tx, conversationId);
      return { removed: true };
    });
    return { ...result, conversationId: metadata.conversationId, messageId: metadata.messageId };
  }

  /** Update activity when the creator reconnects to an existing headless room. */
  async touchCallActivity(callId: string, now: Date): Promise<void> {
    await this.db.call.update({ where: { id: callId }, data: { lastActivityAt: now } });
  }

  /**
   * Patches the thread's anchor message content with the AI-generated title
   * once it's ready (called from noteTakerTranscriptService, well after the
   * recording itself has ended and updateThreadMessageOnEnd already ran).
   * Mirrors how a regular call's ended message shows its AI text directly as
   * message.content — RecordingBubble reads this straight off the message,
   * no separate live query on the Call row needed for the ended-state title.
   * No-op for recordings that weren't started from a thread.
   */
  async updateThreadMessageTitle(callId: string, title: string): Promise<void> {
    const call = await this.db.call.findUnique({ where: { id: callId }, select: { metadata: true } });
    const metadata = (call?.metadata as NoteTakerCallMetadata | null) ?? {};
    if (!metadata.messageId) return;

    await this.db.message.update({
      where: { messageId: metadata.messageId },
      data: { content: title },
    });
  }

  /**
   * Create the thread's single anchor message for a thread-linked recording.
   * Returns false (no throw) if the conversation/channel/membership checks fail.
   */
  async createThreadAnchorMessage(params: {
    callId: string;
    conversationId: string;
    channelId: string;
    messageId: string;
    callExternalId: string;
    createdBy: string;
    workspaceId: string;
    notesCanvasId: string;
    detailedSummaryCanvasId: string;
  }): Promise<boolean> {
    const {
      callId,
      conversationId,
      channelId,
      messageId,
      callExternalId,
      createdBy,
      workspaceId,
      notesCanvasId,
      detailedSummaryCanvasId,
    } = params;

    const conversation = await repositories.conversations.findByIdAndWorkspace(conversationId, workspaceId);
    if (!conversation || conversation.channelId !== channelId) {
      return false;
    }
    const isMember = await repositories.channelParticipants.isParticipant(channelId, createdBy);
    if (!isMember) {
      return false;
    }

    const initiator = await this.db.user.findUnique({
      where: { id: createdBy },
      select: { name: true, displayName: true },
    });

    const now = new Date();
    const existingMetadata: Record<string, unknown> =
      conversation.metadata && typeof conversation.metadata === 'object' && !Array.isArray(conversation.metadata)
        ? (conversation.metadata as Record<string, unknown>)
        : {};

    // Anchor message, conversation stamp, and call metadata must land atomically.
    await createThreadAnchorMessageTx(this, messageId, conversationId, workspaceId, initiator, now, callExternalId, notesCanvasId, createdBy, existingMetadata, callId, detailedSummaryCanvasId, channelId);

    // Bumps reply count only after the transaction above has committed.
    await repositories.conversations.incrementReplyCount(conversationId, now);

    return true;
  }

  /**
   * End the headless call when its creator leaves. Headless rooms are
   * single-user, so there is no participant presence table to update or count.
   */
  async handleParticipantLeave(params: {
    callExternalId: string;
    userId: string;
    leftAt: Date;
  }): Promise<{ shouldEndCall: boolean; call: DbCall | null }> {
    const { callExternalId, userId, leftAt } = params;

    return handleParticipantLeaveTx(this, callExternalId, userId, leftAt);
  }

  /**
   * Authoritative room-closed fallback (mirrors callRepository.handleRoomFinished),
   * simplified for note-taker: no SCHEDULED revert, no system message.
   * conversation.callId clearing for thread-linked recordings happens inside
   * updateThreadMessageOnEnd (no-op for recordings with no conversation).
   */
  async handleRoomFinished(params: {
    callExternalId: string;
    endedAt: Date;
  }): Promise<{ shouldEndCall: boolean; call: DbCall | null }> {
    const { callExternalId, endedAt } = params;

    return handleRoomFinishedTx(this, callExternalId, endedAt);
  }
}

export const noteTakerCallRepository = new NoteTakerCallRepository();



