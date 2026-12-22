import { transaction } from '../base';

/** How far ahead of the worker's clock a message's scheduled time may be and still be sent: timer and clock drift. */
export const DELAYED_MESSAGE_EARLY_TOLERANCE_MS = 60_000;

export function processJobTx(prisma: any, delayedMessageId: string) {
  return transaction(['Channel', 'ChannelParticipant', 'DelayedMessage'], 'processJob: delayed message claim plus channel and membership checks must commit atomically; tx is not ACL-wrapped', prisma, async (ptx: any) => {
    const msg = await ptx.delayedMessage.findUnique({ where: { id: delayedMessageId } });
    if (!msg) {
      return { kind: 'missing' as const };
    }
    if (msg.status === 'SENT' || msg.status === 'FAILED' || msg.status === 'CANCELLED') {
      return { kind: 'terminal' as const, status: msg.status };
    }
    // A message whose scheduled time has not come is left as it is, unclaimed.
    const scheduledFor = Number(msg.scheduledFor);
    if (Number.isFinite(scheduledFor) && scheduledFor > Date.now() + DELAYED_MESSAGE_EARLY_TOLERANCE_MS) {
      return { kind: 'not_due' as const, scheduledFor };
    }

    await ptx.delayedMessage.update({
      where: { id: delayedMessageId },
      data: { status: 'SENDING' },
    });

    const channelId: string = msg.channelId;
    const senderId: string = msg.senderId;

    const channel = await ptx.channel.findUnique({ where: { id: channelId } });
    if (!channel || channel.isArchived) {
      const failureReason = 'Channel deleted';
      await ptx.delayedMessage.update({
        where: { id: delayedMessageId },
        data: { status: 'FAILED', failureReason },
      });
      return {
        kind: 'delivery_blocked' as const,
        failureReason,
        channelId,
        senderId,
        log: `[DelayedMessageWorker] Channel ${channelId} not found or archived – permanent failure for delayedMessageId=${delayedMessageId}`,
      };
    }

    const participant = await ptx.channelParticipant.findUnique({
      where: { channelId_userId: { channelId, userId: senderId } },
    });
    if (!participant) {
      const failureReason = 'Sender no longer has access';
      await ptx.delayedMessage.update({
        where: { id: delayedMessageId },
        data: { status: 'FAILED', failureReason },
      });
      return {
        kind: 'delivery_blocked' as const,
        failureReason,
        channelId,
        senderId,
        log: `[DelayedMessageWorker] Sender ${senderId} is no longer a member of channel ${channelId} – permanent failure for delayedMessageId=${delayedMessageId}`,
      };
    }

    return {
      kind: 'ready' as const,
      row: {
        channelId,
        conversationId: (msg.conversationId ?? null) as string | null,
        senderId,
        content: msg.content as string,
        hasAttachment: Boolean(msg.hasAttachment),
      },
    };
  });
}
