import { intentKeyFor, type OpenHint, type OpenSurface } from './openIntent.types';

/** Final place to land after `resolving`. The reducer builds `target` from this once. */
export type ResolvedAnchor = {
  conversationId: string;
  messageId: string;
  createdAt: number;
};

export type UnreadBoundary = {
  at: number;
  conversationId?: string;
};

export type ResolvedLocation = {
  surface: OpenSurface;
  anchor: ResolvedAnchor | null;
  unreadBoundary: UnreadBoundary | null;
};

/**
 * The list-tap cursor is stale when nothing happened after it. A tap that counted unread
 * messages is not (as in v2); else the channel's newest activity, when the tap carried it, is
 * the exact test, and the newest known row stands in otherwise.
 */
export const isStaleUnreadBoundary = (
  hint: Pick<OpenHint, 'unreadBoundaryAt' | 'unreadLastActivityAt' | 'unreadCount'>,
  newestKnown: number,
): boolean => {
  const boundaryAt = hint.unreadBoundaryAt;
  if (boundaryAt === undefined || boundaryAt <= 0) {
    return true;
  }
  if (hint.unreadCount !== undefined && hint.unreadCount > 0) {
    return false;
  }
  if (hint.unreadLastActivityAt !== undefined) {
    return hint.unreadLastActivityAt <= boundaryAt;
  }
  return newestKnown > 0 && boundaryAt >= newestKnown;
};

/** The tap carried a cursor that is not known to be stale (the stored rows are not consulted). */
export const hasUnreadBoundary = (
  hint: Pick<OpenHint, 'unreadBoundaryAt' | 'unreadLastActivityAt' | 'unreadCount'>,
): boolean => !isStaleUnreadBoundary(hint, 0);

export const landingKeyForLocation = (location: ResolvedLocation): string => {
  if (location.anchor) {
    return `anchor:${location.anchor.messageId}`;
  }
  if (location.unreadBoundary && location.surface.kind === 'channel') {
    return `unread:${location.unreadBoundary.at}`;
  }
  return 'tail';
};

export const intentWithResolvedSurface = <T extends { surface: OpenSurface; intentKey: string }>(
  intent: T,
  surface: OpenSurface,
): T => ({
  ...intent,
  surface,
  intentKey: intentKeyFor(surface),
});
