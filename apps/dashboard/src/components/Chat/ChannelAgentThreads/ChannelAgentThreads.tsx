import { memo, useMemo, useState, type MouseEvent, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { PencilEdit, ThreeDotsMenuVertical } from '@xyne/icons';
import { CHANNEL_AGENT_THREADS_VISIBLE, CONVERSATION_TITLE_MAX_LENGTH } from '@xyne/shared';
import AvatarGroup from '../../ui/Avatar/AvatarGroup';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../ui/dropdown-menu';
import { cn } from '../../../utils/classNames';
import { formatRelativeTime } from '../../../utils/dateUtils';
import { standaloneNavigate } from '../../../utils/electronApp';
import { useRouterSelector, useStableNavigate } from '../../../hooks/useStableRouter';
import { useChannelAgentThreads } from '../../../hooks/useChannelAgentThreads';
import { useShowChannelAgentThreads } from '../../../hooks/useShowChannelAgentThreads';
import { useInlineEdit } from '../../../hooks/useInlineEdit';
import { useUpdateThreadTitle } from '../../../hooks/useUpdateThreadTitle';
import type {
  AgentThreadItemProps,
  AgentThreadRenameInputProps,
  ChannelAgentThreadsProps,
} from './ChannelAgentThreads.types';
import { toAgentThreadRow } from './ChannelAgentThreads.utils';

export const ChannelAgentThreads = memo(
  ({ channelId }: ChannelAgentThreadsProps): ReactElement | null => {
    const [isExpanded, setIsExpanded] = useState(false);
    const { showChannelAgentThreads } = useShowChannelAgentThreads();
    const threads = useChannelAgentThreads(channelId, showChannelAgentThreads);
    const activeConversationId = useRouterSelector(snapshot => snapshot.params['conversationId']);

    const rows = useMemo(
      () => threads.map(toAgentThreadRow).filter(row => row !== null),
      [threads],
    );
    const activeIndex = rows.findIndex(row => row.conversationId === activeConversationId);
    const showAll = isExpanded || activeIndex >= CHANNEL_AGENT_THREADS_VISIBLE;
    const hiddenCount = rows.length - CHANNEL_AGENT_THREADS_VISIBLE;
    const visibleRows = showAll ? rows : rows.slice(0, CHANNEL_AGENT_THREADS_VISIBLE);

    if (!showChannelAgentThreads || rows.length === 0) {
      return null;
    }

    return (
      <ul aria-label='Agent threads' className='flex flex-col pb-1'>
        {visibleRows.map(row => (
          <AgentThreadItem
            key={row.conversationId}
            row={row}
            channelId={channelId}
            isActive={row.conversationId === activeConversationId}
          />
        ))}
        {hiddenCount > 0 && activeIndex < CHANNEL_AGENT_THREADS_VISIBLE && (
          <li>
            <button
              type='button'
              onClick={() => setIsExpanded(expanded => !expanded)}
              className='flex h-7 w-full items-center rounded-[10px] pl-10 pr-3 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
              aria-expanded={isExpanded}
              data-track-category='CHAT_SIDEBAR'
              data-track-name='TOGGLE_AGENT_THREADS'
            >
              {isExpanded ? 'Show less' : `Show ${hiddenCount} more`}
            </button>
          </li>
        )}
      </ul>
    );
  },
);

ChannelAgentThreads.displayName = 'ChannelAgentThreads';

const ROW_CLASS =
  'mt-px flex h-8 items-center gap-2 rounded-[10px] border border-transparent pl-10 pr-3 text-[13px] transition-colors';

function AgentThreadRenameInput({ row, onDone }: AgentThreadRenameInputProps): ReactElement {
  const updateTitle = useUpdateThreadTitle();
  const { value, setValue, inputRef, onKeyDown, onBlur } = useInlineEdit({
    initial: row.customTitle,
    onCommit: next => {
      onDone();
      if (next !== row.customTitle) {
        void updateTitle(row.conversationId, next);
      }
    },
    onCancel: onDone,
  });

  return (
    <div className={cn(ROW_CLASS, 'border-sidebar-border bg-sidebar-accent')}>
      <AvatarGroup userIds={row.avatarUserIds} size='xs' className='shrink-0' />
      <input
        ref={inputRef}
        value={value}
        onChange={event => setValue(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        maxLength={CONVERSATION_TITLE_MAX_LENGTH}
        placeholder={row.text}
        aria-label='Thread name'
        data-track-category='CHAT_SIDEBAR'
        data-track-name='RENAME_AGENT_THREAD_INPUT'
        className='min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-sidebar-accent-foreground outline-hidden placeholder:text-muted-foreground'
      />
    </div>
  );
}

function AgentThreadItem({ row, channelId, isActive }: AgentThreadItemProps): ReactElement {
  const navigate = useStableNavigate();
  const [isRenaming, setIsRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const path = `/chat/dir/${channelId}/${row.conversationId}?focusThread=1`;

  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    standaloneNavigate(navigate, path, {
      event,
      state: { trackSource: 'sidebar_agent_thread' },
    });
  };

  if (isRenaming) {
    return (
      <li>
        <AgentThreadRenameInput row={row} onDone={() => setIsRenaming(false)} />
      </li>
    );
  }

  return (
    <li className='group relative'>
      <Link
        to={path}
        onClick={handleClick}
        draggable={false}
        aria-current={isActive ? 'page' : undefined}
        title={row.text}
        className={cn(
          ROW_CLASS,
          isActive
            ? 'border-sidebar-border bg-sidebar-accent font-medium text-sidebar-accent-foreground'
            : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
          row.isUnread && !isActive && 'font-semibold text-sidebar-accent-foreground',
        )}
        data-track-category='CHAT_SIDEBAR'
        data-track-name='OPEN_AGENT_THREAD'
      >
        <AvatarGroup userIds={row.avatarUserIds} size='xs' className='shrink-0' />
        <span className='min-w-0 flex-1 truncate'>{row.text}</span>
        <time
          dateTime={new Date(row.lastActivityAt).toISOString()}
          className={cn(
            'shrink-0 text-[11px] font-normal text-muted-foreground',
            menuOpen ? 'invisible' : 'group-hover:invisible group-focus-within:invisible',
          )}
        >
          {formatRelativeTime(row.lastActivityAt)}
        </time>
      </Link>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type='button'
            className={cn(
              'absolute right-2 top-1/2 -translate-y-1/2 items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
              menuOpen ? 'flex' : 'hidden group-hover:flex group-focus-within:flex',
            )}
            aria-label={`Thread options for ${row.text}`}
            data-track-category='CHAT_SIDEBAR'
            data-track-name='AGENT_THREAD_MENU'
          >
            <ThreeDotsMenuVertical size={14} className='shrink-0' />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align='end'
          onCloseAutoFocus={event => event.preventDefault()}
          className='min-w-[160px]'
        >
          <DropdownMenuItem
            className='gap-2'
            onSelect={() => setIsRenaming(true)}
            data-track-category='CHAT_SIDEBAR'
            data-track-name='RENAME_AGENT_THREAD'
          >
            <PencilEdit size={14} className='shrink-0' />
            <span className='flex-1'>Rename</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
