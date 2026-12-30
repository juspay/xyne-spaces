import type { Zero } from '@rocicorp/zero';
import { Image } from 'expo-image';

import { clearMediaPreviewCache } from '@/src/features/chat/v2/media/mediaPreviewCache';
import { clearMtlsAttachmentCache } from '@/src/hooks/useMtlsAttachmentFile';
import {
  forgetSavedChannel,
  forgetSavedThread,
  listSavedChats,
} from '@/src/machines/queryCacheMachine';
import { getAuthSessionGeneration } from '@/src/services/authSessionLifecycle';
import { getJson, setJson } from '@/src/services/localStorage';
import {
  channelAccessScope,
  hasLostChannels,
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
 * even while the app was closed) removes the pictures saved from channels. Returns whether one was.
 */
export function noteVisibleChannels(
  workspaceId: string,
  userId: string,
  channelIds: readonly string[],
): boolean {
  const scope = channelAccessScope(workspaceId, userId);
  const seen = getJson<SeenChannels>(SEEN_CHANNELS_KEY);
  const lost = hasLostChannels(seen, scope, channelIds);
  const next = nextSeenChannels(seen, scope, channelIds);
  if (next) setJson(SEEN_CHANNELS_KEY, next);
  if (lost) void clearChannelPictures().catch(() => undefined);
  return lost;
}

const ACCESS_RECHECK_MS = 2_000;
/** The session whose saved chats were checked already. */
let checkedZeroClientId: string | null = null;

/**
 * Whether the server answers, twice, that this channel is not there for the user. It still returns
 * a closed DM and a public channel they never joined. Offline there is no answer; it waits.
 */
async function isChannelUnreadable(zero: Zero, channelId: string): Promise<boolean> {
  const read = (): Promise<unknown> =>
    zero.run(queries.getChannelById({ channelId }), { type: 'complete' });
  if (await read()) return false;
  await new Promise(resolve => setTimeout(resolve, ACCESS_RECHECK_MS));
  return !(await read());
}

/**
 * Deletes the saved messages and threads of channels the user can no longer read. Call with a
 * complete list of their channels, once the saved chats are loaded. Looks once per session, for
 * what was lost while the app was closed, and again each time a channel leaves the list.
 */
export async function forgetUnreadableChats(
  zero: Zero,
  visibleChannelIds: readonly string[],
  hasLostChannel: boolean,
): Promise<void> {
  if (!hasLostChannel && checkedZeroClientId === zero.clientID) return;
  checkedZeroClientId = zero.clientID;
  const generation = getAuthSessionGeneration();
  const visible = new Set(visibleChannelIds);
  const isOther = (id: string | undefined): id is string => id !== undefined && !visible.has(id);
  const others = new Set((await listSavedChats()).map(chat => chat.channelId).filter(isOther));

  await Promise.all(
    [...others].map(async channelId => {
      // A failed check keeps the chat; the next start of the app looks again.
      const isUnreadable = await isChannelUnreadable(zero, channelId).catch(() => false);
      if (!isUnreadable || getAuthSessionGeneration() !== generation) return;
      for (const chat of await listSavedChats()) {
        if (chat.channelId !== channelId) continue;
        if (chat.kind === 'channel') forgetSavedChannel(chat.id);
        else forgetSavedThread(chat.id);
      }
    }),
  );
}
