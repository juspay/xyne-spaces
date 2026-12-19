import type React from 'react';
import { useContext } from 'react';
import { useLocation } from 'react-router-dom';
import { SearchResultsContext } from '../components/Chat/SearchResults/SearchResultsContext';
import { ThreadNavigationContext } from '../components/Chat/ThreadNavigationContext';
import { standaloneNavigate } from '../utils/electronApp';
import { usePlatform } from './usePlatform';
import { useRouteContext } from './useRouteContext';
import { useNavigate } from './useWorkspaceNavigate';

export type TicketCardTarget = {
  id: string;
  channelId?: string | null;
  conversationId?: string | null;
};

export const useOpenTicketCard = (
  conversationContext?: 'channel' | 'thread',
  fallbackChannelId?: string,
  fallbackConversationId?: string,
): ((ticket: TicketCardTarget, e: React.MouseEvent | KeyboardEvent) => void) => {
  const navigate = useNavigate();
  const { baseRoute } = useRouteContext();
  const { isMobile } = usePlatform();
  const location = useLocation();
  const { onSelectThread: onSelectSearchThread } = useContext(SearchResultsContext);
  const { openTicket, openRelatedTicket } = useContext(ThreadNavigationContext);

  // In the Desk/email ticket-detail view the user is already looking at the
  // ticket whose card is being rendered in the right-panel thread — instead
  // of bouncing them into the Chat ticket URL, flip the right panel to the
  // Details tab via a `?selectedTab=details` URL param. SupportTicketDetail
  // watches this param reactively.
  const isDeskView = location.pathname.includes('/support');

  return (ticket, e) => {
    const resolvedChannelId = ticket.channelId || fallbackChannelId;
    const resolvedConversationId = ticket.conversationId || fallbackConversationId;
    if (!resolvedChannelId || !resolvedConversationId) return;

    // A host that keeps ticket links on its own surface wins over the desk default below.
    // A host that also opens related tickets in its own panel (SDLC) is handled further down.
    if (openTicket && !openRelatedTicket) {
      openTicket(ticket.id);
      return;
    }

    // A host that keeps tickets in its own panel (SDLC) does the same for the thread's ticket.
    if ((isDeskView || openRelatedTicket) && resolvedConversationId === fallbackConversationId) {
      const params = new URLSearchParams(location.search);
      params.set('selectedTab', 'details');
      void navigate(`${location.pathname}?${params.toString()}`, { replace: true });
      return;
    }

    const isCmdClick = 'metaKey' in e && (e.metaKey || e.ctrlKey);

    if (!isMobile && isCmdClick) {
      const ws = window.location.pathname.split('/').find(s => s.length > 0) ?? '';
      const ticketUrl = `${ws ? `/${ws}` : ''}/chat/dir/${resolvedChannelId}?tab=tickets&ticketId=${ticket.id}&conversationId=${resolvedConversationId}`;
      window.open(ticketUrl, '_blank');
      return;
    }

    if (openRelatedTicket) {
      openRelatedTicket(ticket.id);
      return;
    }

    if (onSelectSearchThread) {
      onSelectSearchThread({
        channelId: resolvedChannelId,
        conversationId: resolvedConversationId,
      });
      return;
    }

    const event = 'clientX' in e ? e : undefined;

    if (conversationContext === 'channel' || conversationContext === 'thread') {
      standaloneNavigate(
        navigate,
        `${baseRoute}/${resolvedChannelId}/${resolvedConversationId}/${ticket.id}?selectedTab=details`,
        { event, state: { trackSource: 'chat_message' } },
      );
    } else {
      standaloneNavigate(navigate, `${baseRoute}/${resolvedChannelId}/${resolvedConversationId}`, {
        event,
        state: { trackSource: 'chat_message' },
      });
    }
  };
};
