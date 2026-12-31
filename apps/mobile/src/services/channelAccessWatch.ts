import type { Zero } from '@rocicorp/zero';
import { ChannelVisibility } from '@xyne/shared';
import { Image } from 'expo-image';

import { clearMediaPreviewCache } from '@/src/features/chat/v2/media/mediaPreviewCache';
import { clearMtlsAttachmentCache } from '@/src/hooks/useMtlsAttachmentFile';
import {
  forgetSavedChannel,
  forgetSavedRows,
  forgetSavedThread,
  listSavedChats,
} from '@/src/machines/queryCacheMachine';
import { getAuthSessionGeneration } from '@/src/services/authSessionLifecycle';
import { getJson, setJson } from '@/src/services/localStorage';
import { removeFromActivitySnapshots } from '@/src/utils/activitySnapshotCache';
import {
  channelAccessScope,
  listLostChannels,
  nextSeenChannels,
  type SeenChannels,
} from '@/src/utils/channelAccess';
import { queries } from '@/src/zero/queries';

/** The channels last seen, to tell when one is lost. Deleted at sign-out. */
export const SEEN_CHANNELS_KEY = '@lotus_seen_channels';

/**
 * Pictures saved from channels: chat previews, opened files and the image caches. They are not
 * kept by channel, so all go; whatever is shown again is downloaded again.
 */
export async function clearChannelPictures(): Promise<void> {
  await Promise.all([
    clearMediaPreviewCache(),
    clearMtlsAttachmentCache(),
    Image.clearDiskCache(),
    Image.clearMemoryCache(),
  ]);
}

/**
 * Called with each complete list of the user's channels. Losing one (left, removed or deleted,
 * even while the app was closed) removes the pictures saved from channels, as does a first list,
 * which can't rule out an earlier loss. Returns the lost ones that were not checked yet.
 */
export function noteVisibleChannels(
  workspaceId: string,
  userId: string,
  channelIds: readonly string[],
): string[] {
  const scope = channelAccessScope(workspaceId, userId);
  const seen = getJson<SeenChannels>(SEEN_CHANNELS_KEY);
  const lost = listLostChannels(seen, scope, channelIds);
  const visible = new Set(channelIds);
  const unchecked = lost
    ? [...new Set([...(seen?.unchecked ?? []), ...lost])].filter(id => !visible.has(id))
    : [];
  const next = nextSeenChannels(seen, scope, channelIds, unchecked);
  if (next) setJson(SEEN_CHANNELS_KEY, next);
  if (!lost || lost.length > 0) void clearChannelPictures().catch(() => undefined);
  return unchecked;
}

function noteChannelChecked(channelId: string): void {
  const seen = getJson<SeenChannels>(SEEN_CHANNELS_KEY);
  if (!seen?.unchecked?.includes(channelId)) return;
  setJson(SEEN_CHANNELS_KEY, { ...seen, unchecked: seen.unchecked.filter(id => id !== channelId) });
}

const ACCESS_RECHECK_MS = 2_000;
/** The session whose saved chats were checked already. */
let checkedZeroClientId: string | null = null;
/** The checks still waiting for an answer, by session and channel. */
const runningChecks = new Set<string>();

/**
 * Whether the server answers, twice, that the user cannot read this channel. They still can read
 * a closed DM and a public channel they never joined. Offline there is no answer; it waits.
 */
async function isChannelUnreadable(zero: Zero, channelId: string): Promise<boolean> {
  const read = async (): Promise<unknown> => {
    const channel = await zero.run(queries.getChannelById({ channelId }), { type: 'complete' });
    if (!channel || channel.visibility === ChannelVisibility.PUBLIC) return channel;
    // An admin still gets a private channel they are not in, but none of its messages.
    return zero.run(queries.channelLatestConversation({ channelId, isMember: true }), {
      type: 'complete',
    });
  };
  if (await read()) return false;
  await new Promise(resolve => setTimeout(resolve, ACCESS_RECHECK_MS));
  return !(await read());
}

/**
 * Deletes the saved messages, threads, pins and Activity of channels the user can no longer read.
 * Call with a complete list of their channels, once the saved chats are loaded. Looks once per session, for
 * what was lost while the app was closed, and again each time a channel leaves the list.
 */
export async function forgetUnreadableChats(
  zero: Zero,
  visibleChannelIds: readonly string[],
  lostChannelIds: readonly string[],
): Promise<void> {
  const isFirstLook = checkedZeroClientId !== zero.clientID;
  if (lostChannelIds.length === 0 && !isFirstLook) return;
  checkedZeroClientId = zero.clientID;
  const generation = getAuthSessionGeneration();
  const { userID, workspaceId } = zero.context;
  const visible = new Set(visibleChannelIds);
  const isOther = (id: string | undefined): id is string => id !== undefined && !visible.has(id);
  const savedChats = isFirstLook ? await listSavedChats() : [];
  const savedIds = savedChats.map(chat => chat.channelId).filter(isOther);

  await Promise.all(
    [...new Set([...savedIds, ...lostChannelIds])].map(async channelId => {
      const check = `${zero.clientID}:${channelId}`;
      if (runningChecks.has(check)) return;
      runningChecks.add(check);
      // A failed check keeps the chat; it stays noted, so a later look tries again.
      const isUnreadable = await isChannelUnreadable(zero, channelId).catch(() => null);
      runningChecks.delete(check);
      if (isUnreadable === null || getAuthSessionGeneration() !== generation) return;
      if (!isUnreadable) return noteChannelChecked(channelId);
      for (const chat of await listSavedChats()) {
        if (chat.channelId !== channelId) continue;
        if (chat.kind === 'channel') forgetSavedChannel(chat.id);
        else forgetSavedThread(chat.id);
      }
      removeFromActivitySnapshots(userID, workspaceId, row => row.channelId === channelId);
      // Only rows that hold a message: a conversation or an activity.
      await forgetSavedRows(
        row => row.channelId === channelId && ('initialMessageId' in row || 'actorAction' in row),
      );
      if (getAuthSessionGeneration() === generation) noteChannelChecked(channelId);
    }),
  );
}
