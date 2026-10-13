import { useMemo, type ReactElement } from 'react';

import type { OpenIntent } from '../intent/openIntent.types';
import { EMPTY_WINDOW } from '../data/conversationWindow';
import { localMessageCreatedAt } from '../local/lookup';
import { ChatConversationView } from './ChatConversationView';
import { useChatOpen, useChatOpenWindow, type ChatOpenSession } from './useChatOpen';
import { useOpenDebug } from '../observability/openDebug';

import type { ResolvedLocation } from '../intent/resolvedLocation';
import type { Result } from '../intent/openIntent.types';
import type { OpenFailure } from '../types/openFailure';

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
  parentTicketMd: string | null;
  parentTicketId: string | null;
  isTranscript: boolean;
  onParentTicketPress?: () => void;
  onBeforeMarkUnread?: () => void;
  onMarkUnreadFailure?: () => void;
  onVisible?: NonNullable<ChatConversationProps['onVisible']>;
};

/**
 * Two opens, one subscribe rule:
 *
 *   tail   — tap / unread / share / restore. Read stored rows, sync the latest page.
 *            Unread is a divider in the list, not a landing.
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
  // Where a named message sits: from its landing target, else from the stored row.
  const anchored = session.target.kind === 'anchor';
  const anchorAt = session.target.kind === 'anchor' ? session.target.createdAt : 0;
  const aroundCursor = useMemo(
    () => (anchorAt > 0 ? anchorAt : anchored ? localMessageCreatedAt(intent) : 0),
    [anchorAt, anchored, intent],
  );
  const host: HostProps = {
    intent,
    session,
    parentTicketMd,
    parentTicketId,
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
    return <ChatConversationView {...host} window={EMPTY_WINDOW} />;
  }
  return <ChatConversationSubscribed {...host} />;
}

function ChatConversationSubscribed(props: HostProps): ReactElement {
  const { intent, session } = props;
  const window = useChatOpenWindow(intent, session.target, session.state, session.dispatch);
  return <ChatConversationView {...props} window={window} />;
}
