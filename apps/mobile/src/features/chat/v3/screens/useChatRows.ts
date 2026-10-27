import { BookmarkEntityType } from '@xyne/shared';
import { useMemo, useRef } from 'react';

import { injectParentTicket } from '../data/injectParentTicket';
import { useChatSubscriptions } from '../data/useChatSubscriptions';
import { newInputCache, toConversationInputs } from '../data/toConversationInput';
import type { ConversationWindow } from '../data/conversationWindow';
import type { OpenIntent } from '../intent/openIntent.types';
import { buildRows } from '../model/buildRows';
import { applyThreadReplyChrome } from '../model/threadReplyChrome';
import { channelKindOf } from '../model/conversationInput';
import type { ChatRow } from '../model/chatRow.types';

/**
 * Builds the paint-ready row model from the SQLite window.
 *
 * The `map → toConversationInput → buildRows` pipeline is pure given its
 * inputs, but it is O(n) over the whole window and does a `JSON.parse` per
 * message (attachments, link previews, reactions). It must NOT re-run on every
 * render — only when a real input changes — otherwise unrelated re-renders
 * (keyboard show/hide, jump-to-latest toggle, viewport sync) each pay the full
 * rebuild cost on the main thread. `reuseUnchanged` inside `buildRows` keeps
 * row *identities* stable so rows do not re-render; this memo keeps the
 * *rebuild itself* from firing.
 *
 * Deps are the stable references the pipeline actually reads:
 *   - `conversations` — the source window (rows read from SQLite).
 *   - `isEntityBookmarked` — a `useCallback` whose identity changes exactly
 *     when bookmark data changes, so bookmark toggles still repaint.
 *   - channel kind, current user, thread id, and the frozen unread divider
 *     from the list-tap hint (an unread open may land on it; see `useUnreadPlacement`).
 * `previous` is a ref (stable) and is intentionally excluded from deps.
 */
export const useChatRows = (
  intent: OpenIntent,
  window: ConversationWindow,
  parentTicketMd: string | null = null,
  parentTicketId: string | null = null,
): ChatRow[] => {
  const { channel, self, bookmarks } = useChatSubscriptions(intent.surface.channelId);
  const previous = useRef<readonly ChatRow[]>([]);
  const currentUserId = self?.id ?? '';
  const channelId = intent.surface.channelId;
  const threadId = intent.surface.kind === 'channel' ? undefined : intent.surface.threadId;
  const scopeType = channel?.scopeType;
  const unreadBoundaryAt = intent.hint.unreadBoundaryAt;
  const unreadBoundaryConversationId = intent.hint.unreadBoundaryConversationId;
  const { isEntityBookmarked } = bookmarks;
  const conversations = useMemo(
    () => injectParentTicket(window.conversations, parentTicketMd, parentTicketId),
    [window.conversations, parentTicketMd, parentTicketId],
  );
  const inputs = useRef(newInputCache());

  return useMemo(() => {
    const built = toConversationInputs(
      inputs.current,
      conversations,
      {
        channelId,
        currentUserId,
        isBookmarked: (messageId: string): boolean =>
          Boolean(isEntityBookmarked(messageId, BookmarkEntityType.MESSAGE)),
        ...(threadId ? { threadId } : {}),
      },
      isEntityBookmarked,
    );
    const rows = applyThreadReplyChrome(
      buildRows(built, {
        channelId,
        channelKind: channelKindOf(scopeType),
        currentUserId,
        ...(unreadBoundaryAt !== undefined ? { unreadBoundaryAt } : {}),
        ...(unreadBoundaryConversationId !== undefined ? { unreadBoundaryConversationId } : {}),
        previousRows: previous.current,
      }),
      !!threadId,
    );
    previous.current = rows;
    return rows;
  }, [
    conversations,
    channelId,
    currentUserId,
    threadId,
    scopeType,
    unreadBoundaryAt,
    unreadBoundaryConversationId,
    isEntityBookmarked,
  ]);
};
