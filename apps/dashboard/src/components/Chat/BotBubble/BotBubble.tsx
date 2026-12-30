import React, { ReactElement, useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { TicketLineCard } from '../../flowUI/nodes/TicketLineCard';
import { useAllVisibleChannels } from '../../../hooks/useChannels';
import { useOpenTicketCard } from '../../../hooks/useOpenTicketCard';

import { parseTicketMd, parseSubTicketsMd } from '@xyne/shared';
import { ConversationWithTicket } from '../../ui/MessageBubble/MessageBubble.types';

interface BotBubbleProps {
  messageId?: string;
  channelId?: string;
  conversation?: ConversationWithTicket;
  context?: 'channel' | 'thread' | undefined;
}

type TicketCardSummaryFromMd = NonNullable<ReturnType<typeof parseTicketMd>>;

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
    <div className='w-full mt-1'>
      <TicketLineCard
        ticketId={ticket.id}
        xyneId={ticket.xyneId}
        title={ticket.title ?? ''}
        status={ticket.statusV2}
        priority={ticket.priority}
        assigneeId={ticket.assignedTo}
        onOpen={e => openTicketCard(ticket, e)}
        trackCategory='CHAT_BUBBLE'
        trackName='OPEN_TICKET_FROM_BOT_BUBBLE'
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
  const { total, items } = useMemo(() => parseSubTicketsMd(subTicketsMd), [subTicketsMd]);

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
                <TicketLineCard
                  ticketId={child.id}
                  xyneId={child.xyneId}
                  title={child.title ?? ''}
                  status={child.statusV2}
                  priority={child.priority}
                  assigneeId={child.assignedTo}
                  {...(canOpen && {
                    onOpen: (e: React.MouseEvent | KeyboardEvent) => openTicketCard(child, e),
                  })}
                  trackCategory='TICKET_CARD'
                  trackName='OPEN_SUB_TICKET'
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
