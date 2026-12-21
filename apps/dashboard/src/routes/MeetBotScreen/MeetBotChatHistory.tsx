import { useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChatChatting, ChevronBigDown, PinSlant, PlusDefault } from '@xyne/icons';
import { SessionHistory, useSessionRowActions } from '../../components/AIScreen/AISidebar';
import { Button } from '../../components/ui/Button/Button';
import { useV2SessionsList } from '../../hooks/useAskAISessionsV2';
import { cn } from '../../utils/classNames';

// The meetings' section label, so both halves of the sidebar share one heading style.
const CHATS_LABEL =
  'mb-0.5 flex h-7 items-center gap-1.5 px-3 text-xs font-medium tracking-[0.48px] text-sidebar-foreground transition-colors';
const LABEL_ICON = 'shrink-0 text-muted-foreground';

/** The chat open in the main panel, from `meet-bot/chat/:sessionId`. */
const useActiveChatId = (): string | undefined =>
  /\/meet-bot\/chat\/([^/]+)/.exec(useLocation().pathname)?.[1];

/**
 * The sidebar's chat history: Ask AI's own sessions, rows and row actions, as Ask AI's agent
 * (the one Meet Bot chats with). Like ChatGPT and Claude: newest first, pinned above.
 */
export function MeetBotChatHistory(): ReactElement {
  const navigate = useNavigate();
  const [open, setOpen] = useState(true);
  // Swap for the `meet-bot` agent's slug once it exists.
  const { conversations } = useV2SessionsList({ agentSlug: 'ask-ai' });
  const pinned = conversations.filter(chat => chat.isStarred);
  const recent = conversations.filter(chat => !chat.isStarred);
  const rowHandlers = useSessionRowActions({
    activeSessionId: useActiveChatId(),
    onSelectSession: id => void navigate(`chat/${id}`),
    onCreateChat: () => void navigate('chat/new'),
  });

  return (
    <div className='mt-4 border-t border-sidebar-border-muted pt-3'>
      {pinned.length > 0 && (
        <section aria-label='Pinned' className='mb-3'>
          <h3 className={CHATS_LABEL}>
            <PinSlant size={14} aria-hidden='true' className={LABEL_ICON} />
            Pinned
          </h3>
          <SessionHistory sessions={pinned} showEmpty={false} compact {...rowHandlers} />
        </section>
      )}
      <section aria-label='Chats'>
        <h3 className='relative'>
          <button
            type='button'
            onClick={() => setOpen(value => !value)}
            aria-expanded={open}
            className={cn(CHATS_LABEL, 'group w-full hover:text-sidebar-accent-foreground')}
            data-track-category='meet-bot'
            data-track-name='toggle-chats'
          >
            <ChatChatting size={14} aria-hidden='true' className={LABEL_ICON} />
            Chats
            {/* Shown on hover or when closed, like ChatGPT's section toggles. */}
            <ChevronBigDown
              size={12}
              aria-hidden
              className={cn(
                'shrink-0 transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]',
                open
                  ? 'opacity-0 group-focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100'
                  : '-rotate-90',
              )}
            />
          </button>
          <Button
            variant='ghost'
            size='iconSm'
            onClick={() => void navigate('chat/new')}
            aria-label='New chat'
            title='New chat'
            className='absolute right-1 top-1/2 size-6 -translate-y-1/2 text-muted-foreground rounded-lg'
            data-track-category='meet-bot'
            data-track-name='chat-new'
          >
            <PlusDefault size={14} aria-hidden='true' />
          </Button>
        </h3>
        {open && (
          <SessionHistory
            sessions={recent}
            showEmpty={pinned.length === 0}
            compact
            {...rowHandlers}
          />
        )}
      </section>
    </div>
  );
}
