import { Image } from 'expo-image';

import { clearMediaPreviewCache } from '@/src/features/chat/v2/media/mediaPreviewCache';
import { clearMtlsAttachmentCache } from '@/src/hooks/useMtlsAttachmentFile';
import { getJson, setJson } from '@/src/services/localStorage';
import {
  channelAccessScope,
  hasLostChannels,
  nextSeenChannels,
  type SeenChannels,
} from '@/src/utils/channelAccess';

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
 * even while the app was closed) removes the pictures saved from channels.
 */
export function noteVisibleChannels(
  workspaceId: string,
  userId: string,
  channelIds: readonly string[],
): void {
  const scope = channelAccessScope(workspaceId, userId);
  const seen = getJson<SeenChannels>(SEEN_CHANNELS_KEY);
  const lost = hasLostChannels(seen, scope, channelIds);
  const next = nextSeenChannels(seen, scope, channelIds);
  if (next) setJson(SEEN_CHANNELS_KEY, next);
  if (lost) void clearChannelPictures().catch(() => undefined);
}
