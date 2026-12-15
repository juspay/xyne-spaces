import { ReactElement, useMemo } from 'react';
import { format } from 'date-fns';
import { Loader2, MessageSquare } from 'lucide-react';
import { useMeetChat } from '../../../hooks/useMeetChat';
import type { MeetChatTabProps } from './MeetChatTab.types';
import { groupMessages, splitLinks } from './MeetChatTab.utils';

/** The message's text, its http(s) links clickable (opened in a new tab, no referrer). */
function MessageText({ text }: { text: string }): ReactElement {
  return (
    <p className='text-sm leading-relaxed whitespace-pre-wrap break-words'>
      {splitLinks(text).map((part, index) =>
        index % 2 === 1 ? (
          <a
            key={index}
            href={part}
            target='_blank'
            rel='noopener noreferrer'
            className='text-primary underline underline-offset-2 break-all'
          >
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  );
}

/** The Google Meet chat Xyne Automatic captured for this call, opened in this browser. */
export function MeetChatTab({ externalId, messageCount }: MeetChatTabProps): ReactElement {
  const chat = useMeetChat(externalId, messageCount, true);
  const groups = useMemo(() => groupMessages(chat.data ?? []), [chat.data]);

  if (chat.isLoading) {
    return (
      <div className='flex items-center gap-2 text-sm text-muted-foreground'>
        <Loader2 className='size-4 animate-spin' />
        Loading chat...
      </div>
    );
  }
  if (chat.isError) {
    return (
      <div className='flex items-center gap-3 text-sm text-muted-foreground'>
        <span>The meeting chat couldn&apos;t be loaded.</span>
        <button
          onClick={() => void chat.refetch()}
          data-track-category='CallDetail'
          data-track-name='meet-chat-retry'
          className='rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent'
        >
          Try again
        </button>
      </div>
    );
  }
  if (groups.length === 0) {
    return <p className='text-sm text-muted-foreground'>No chat messages in this meeting.</p>;
  }
  return (
    <div className='flex flex-col gap-4'>
      <p className='flex items-center gap-1.5 text-xs text-muted-foreground'>
        <MessageSquare className='size-3.5' />
        Messages sent in the Google Meet chat while Xyne Automatic was in the meeting.
      </p>
      <ol className='flex flex-col gap-4'>
        {groups.map(group => (
          <li key={group.messages[0]!.id} className='flex flex-col gap-1'>
            <div className='flex items-baseline gap-2'>
              <span className='text-xs font-semibold text-foreground'>{group.sender}</span>
              <time
                dateTime={new Date(group.timestamp * 1000).toISOString()}
                className='font-mono text-xs text-muted-foreground'
              >
                {format(new Date(group.timestamp * 1000), 'p')}
              </time>
            </div>
            {group.messages.map(message => (
              <MessageText key={message.id} text={message.text} />
            ))}
          </li>
        ))}
      </ol>
    </div>
  );
}
