import React, { ReactElement, useContext, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { TicketCardV2 } from '../../Tickets/TicketCardV2/TicketCardV2';
import { useAllVisibleChannels } from '../../../hooks/useChannels';
import { usePlatform } from '../../../hooks/usePlatform';

import { parseTicketMd, parseSubTicketsMd } from '@xyne/shared';
import { useCachedQuery } from '../../../hooks/useCachedQuery';
import { queries } from '../../../zero/queries';
import { ConversationWithTicket } from '../../ui/MessageBubble/MessageBubble.types';
import { useRouteContext } from '../../../hooks/useRouteContext';
import { standaloneNavigate } from '../../../utils/electronApp';
import { useLocation } from 'react-router-dom';
import { SearchResultsContext } from '../SearchResults/SearchResultsContext';
import { ThreadNavigationContext } from '../ThreadNavigationContext';
import { useNavigate } from '../../../hooks/useWorkspaceNavigate';

interface BotBubbleProps {
  messageId?: string;
  channelId?: string;
  conversation?: ConversationWithTicket;
  context?: 'channel' | 'thread' | undefined;
}

type TicketCardSummaryFromMd = NonNullable<ReturnType<typeof parseTicketMd>>;

type TicketCardTarget = {
  id: string;
  channelId?: string | null;
  conversationId?: string | null;
};

const useOpenTicketCard = (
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

const TicketDisplayModeV2: React.FC<{
  ticket: TicketCardSummaryFromMd;
  channelId?: string;
  conversationContext?: 'channel' | 'thread' | undefined;
  conversationId?: string;
}> = ({ ticket, channelId, conversationContext, conversationId }) => {
  const openTicketCard = useOpenTicketCard(conversationContext, channelId, conversationId);

  if (!(ticket.channelId || channelId) || !(ticket.conversationId || conversationId)) {
    return null;
  }

  return (
    <div
      className='w-full mt-2'
      data-track-category='CHAT_BUBBLE'
      data-track-name='OPEN_TICKET_FROM_BOT_BUBBLE'
    >
      <TicketCardV2
        ticket={ticket}
        onClick={e => openTicketCard(ticket, e)}
        isConversation={true}
      />
    </div>
  );
};

const SubTicketsTree: React.FC<{
  parentTicket: TicketCardSummaryFromMd;
  subTicketsMd: string;
  channelId?: string;
  conversationContext?: 'channel' | 'thread' | undefined;
  conversationId?: string;
}> = ({ parentTicket, subTicketsMd, channelId, conversationContext, conversationId }) => {
  const openTicketCard = useOpenTicketCard(conversationContext, channelId, conversationId);
  const visibleChannels = useAllVisibleChannels();
  const accessibleChannelIds = useMemo(
    () => new Set(visibleChannels.map(channel => channel.id)),
    [visibleChannels],
  );
  const { total, items: mdItems } = useMemo(() => parseSubTicketsMd(subTicketsMd), [subTicketsMd]);
  // sub_tickets_md carries no title (it is sealed): each child's comes from its synced tickets row.
  const childIds = useMemo(() => mdItems.map(child => child.id), [mdItems]);
  const [childTickets] = useCachedQuery(queries.ticketsByIds({ ticketIds: childIds }), {
    enabled: childIds.length > 0,
  });
  const items = useMemo(() => {
    const titles = new Map(childTickets.map(ticket => [ticket.id, ticket.title]));
    return mdItems.map(child => ({ ...child, title: child.title || titles.get(child.id) || '' }));
  }, [mdItems, childTickets]);

  if (items.length === 0) return null;

  const shown = items.slice(0, 2);
  const hasMore = total > 2;

  return (
    <div className='w-full'>
      {shown.map((child, index) => {
        const hasFollowingRow = index < shown.length - 1 || hasMore;
        const canOpen = !child.channelId || accessibleChannelIds.has(child.channelId);
        return (
          <div key={child.id} className='flex items-stretch'>
            <div className='relative w-9 shrink-0'>
              <div className='absolute bottom-1/2 left-3.5 right-0 top-0 rounded-bl-[10px] border-b-2 border-l-2 border-border' />
              {hasFollowingRow && (
                <div className='absolute -bottom-2 left-3.5 top-1/2 border-l-2 border-border' />
              )}
            </div>
            <div
              className={canOpen ? 'min-w-0 flex-1 pt-2' : 'min-w-0 flex-1 cursor-not-allowed pt-2'}
              {...(!canOpen && { title: 'You do not have access to this ticket' })}
            >
              <div className={canOpen ? undefined : 'pointer-events-none opacity-60'}>
                <TicketCardV2
                  ticket={child}
                  isConversation
                  {...(canOpen && {
                    onClick: (e: React.MouseEvent | KeyboardEvent) => openTicketCard(child, e),
                  })}
                />
              </div>
            </div>
          </div>
        );
      })}
      {hasMore && (
        <div className='flex items-stretch'>
          <div className='relative w-9 shrink-0'>
            <div className='absolute bottom-1/2 left-3.5 right-0 top-0 rounded-bl-[10px] border-b-2 border-l-2 border-border' />
          </div>
          <div className='pt-2.5'>
            <button
              type='button'
              className='inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
              onClick={e => openTicketCard(parentTicket, e)}
              data-track-category='TICKET_CARD'
              data-track-name='VIEW_ALL_SUB_TICKETS'
              data-track-metadata={JSON.stringify({ ticketId: parentTicket.id })}
            >
              View all {total} sub-tickets
              <ChevronRight className='size-3.5' />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const BotBubble: React.FC<BotBubbleProps> = ({
  messageId,
  channelId,
  conversation,
  context,
}): ReactElement | null => {
  const ticketMd = (conversation as { ticket_md?: string | null } | undefined)?.ticket_md;
  const ticketSummary = ticketMd ? parseTicketMd(ticketMd) : null;
  const subTicketsMd = conversation?.sub_tickets_md;

  // Display existing ticket (md-only)
  if (ticketSummary && conversation?.initialMessageId === messageId) {
    return (
      <>
        <TicketDisplayModeV2
          ticket={ticketSummary}
          conversationContext={context}
          {...(channelId && { channelId: channelId })}
          {...(conversation && { conversationId: conversation.conversationId })}
        />
        {subTicketsMd && (
          <SubTicketsTree
            parentTicket={ticketSummary}
            subTicketsMd={subTicketsMd}
            conversationContext={context}
            {...(channelId && { channelId: channelId })}
            {...(conversation && { conversationId: conversation.conversationId })}
          />
        )}
      </>
    );
  }

  return null;
};
