import {
  CHANNEL_NAME_MAX_LENGTH,
  CHANNEL_NAME_MIN_LENGTH,
  normalizeChannelName,
} from '@xyne/shared';

export { CHANNEL_NAME_MIN_LENGTH };

/**
 * The channel's handle for a name as typed: "Design review" becomes
 * `design-review`.
 *
 * The name is typed freely and the handle shown under it, rather than the
 * field rewriting itself on every keystroke. Built on the shared rule the
 * server and the web app use, then tidied: runs of hyphens become one, and
 * none are left at either end, so a trailing space does not leave a dangling
 * `-` behind.
 */
export function channelHandle(name: string): string {
  return trimHyphens(
    trimHyphens(normalizeChannelName(name.trim()).replace(/-{2,}/g, '-')).slice(
      0,
      CHANNEL_NAME_MAX_LENGTH,
    ),
  );
}

function trimHyphens(value: string): string {
  return value.replace(/^-+|-+$/g, '');
}

/** Whether a handle is long enough to be a channel's. */
export function isUsableHandle(handle: string): boolean {
  return handle.length >= CHANNEL_NAME_MIN_LENGTH;
}

export type ChannelVisibility = 'PUBLIC' | 'PRIVATE';

/**
 * What the channel is created as. An explicit choice wins. Without one, a
 * channel that starts with people in it is private — picking who is in it
 * first usually means a small working group — and one with nobody yet is
 * public, for anyone to find and join.
 */
export function effectiveVisibility(
  choice: ChannelVisibility | null,
  memberCount: number,
): ChannelVisibility {
  return choice ?? (memberCount > 0 ? 'PRIVATE' : 'PUBLIC');
}

/** A tag as stored: trimmed and lower case. Empty when nothing is left. */
export function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase();
}
