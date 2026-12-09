import { recomputeChannelUnreadCounts } from "@/bypassAcl/workspace/zero";

/** Recomputes every recipient's unread count, so it reads and writes other users' rows. */
export async function handleUnreadCount(
    channelId: string,
    isDMChannel: boolean,
    channelParticipants: Array<{ userId: string }>,
    senderId?: string
  ): Promise<void> {
    return recomputeChannelUnreadCounts(channelId, isDMChannel, channelParticipants, senderId);
  }
