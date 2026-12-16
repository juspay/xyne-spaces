import { useMemo, type ReactElement } from 'react';

import type { OpenIntent } from '../intent/openIntent.types';
import { EMPTY_WINDOW } from '../data/conversationWindow';
import { localMessageCreatedAt } from '../local/lookup';
import { ChatConversationView } from './ChatConversationView';
import { useChatOpen, useChatOpenWindow, type ChatOpenSession } from './useChatOpen';
import { useOpenDebug } from '../observability/openDebug';
import { useMarkThreadReadOnLeave } from '../read/useReadCursor';

import type { ResolvedLocation } from '../intent/resolvedLocation';
import type { Result } from '../intent/openIntent.types';
import type { OpenFailure } from '../types/openFailure';
import type { ChatRow } from '../model/chatRow.types';

const EMPTY_ROWS: readonly ChatRow[] = [];

export type ChatConversationProps = {
  intent: OpenIntent;
  location: Result<ResolvedLocation, OpenFailure> | null;
  parentTicketMd?: string | null;
  parentTicketId?: string | null;
  isTranscript?: boolean;
  onParentTicketPress?: () => void;
  onBeforeMarkUnread?: () => void;
  onMarkUnreadFailure?: () => void;
  onVisible?: (row: { conversationId: string; createdAt: number } | null, atEnd: boolean) => void;
};

type HostProps = {
  intent: OpenIntent;
  session: ChatOpenSession;
  isTranscript: boolean;
  onParentTicketPress?: () => void;
  onBeforeMarkUnread?: () => void;
  onMarkUnreadFailure?: () => void;
  onVisible?: NonNullable<ChatConversationProps['onVisible']>;
};

/**
 * Three opens, one subscribe rule:
 *
 *   tail   — tap / share / restore. Read stored rows, sync the latest page.
 *   unread — a tap with unread messages. Lands on the New messages divider, or on the newest
 *            message when the data says there is none; decided once.
 *   anchor — notification, activity, deeplink, search, forward.
 *            Channel waits for the around-cursor. Thread subscribes now.
 */
export function ChatConversation({
  intent,
  location,
  parentTicketMd = null,
  parentTicketId = null,
  isTranscript = false,
  onParentTicketPress,
  onBeforeMarkUnread,
  onMarkUnreadFailure,
  onVisible,
}: ChatConversationProps): ReactElement {
  const session = useChatOpen(intent, location);
  useMarkThreadReadOnLeave(
    intent.surface.channelId,
    intent.surface.kind === 'channel' ? undefined : intent.surface.threadId,
  );
  // Where a named message sits: from its landing target, else from the stored row.
  const anchored = session.target.kind === 'anchor';
  const anchorAt = session.target.kind === 'anchor' ? session.target.createdAt : 0;
  const aroundCursor = useMemo(
    () => (anchorAt > 0 ? anchorAt : anchored ? localMessageCreatedAt(intent) : 0),
    [anchorAt, anchored, intent],
  );
  const host = {
    intent,
    session,
    isTranscript,
    ...(onParentTicketPress !== undefined ? { onParentTicketPress } : {}),
    ...(onBeforeMarkUnread !== undefined ? { onBeforeMarkUnread } : {}),
    ...(onMarkUnreadFailure !== undefined ? { onMarkUnreadFailure } : {}),
    ...(onVisible !== undefined ? { onVisible } : {}),
  };
  const waitingForCursor =
    intent.surface.kind === 'channel' && session.target.kind === 'anchor' && aroundCursor <= 0;
  useOpenDebug(intent.intentKey, 'conversation', {
    entry: intent.entry,
    surface: intent.surface.kind,
    location: location === null ? 'pending' : location.ok ? 'ok' : location.error.reason,
    status: session.state.status,
    target: session.target.kind,
    cursor: aroundCursor > 0 ? 1 : 0,
    branch: waitingForCursor ? 'wait-cursor' : 'subscribed',
  });
  if (waitingForCursor) {
    return (
      <ChatConversationView
        {...host}
        window={EMPTY_WINDOW}
        rows={EMPTY_ROWS}
        lateUnreadDivider={false}
      />
    );
  }
  return (
    <ChatConversationSubscribed
      {...host}
      parentTicketMd={parentTicketMd}
      parentTicketId={parentTicketId}
    />
  );
}

function ChatConversationSubscribed({
  parentTicketMd,
  parentTicketId,
  ...props
}: HostProps & { parentTicketMd: string | null; parentTicketId: string | null }): ReactElement {
  const { intent, session } = props;
  const { window, rows, lateUnreadDivider } = useChatOpenWindow(
    intent,
    session.target,
    session.state,
    session.dispatch,
    { md: parentTicketMd, id: parentTicketId },
  );
  return (
    <ChatConversationView
      {...props}
      window={window}
      rows={rows}
      lateUnreadDivider={lateUnreadDivider}
    />
  );
}
