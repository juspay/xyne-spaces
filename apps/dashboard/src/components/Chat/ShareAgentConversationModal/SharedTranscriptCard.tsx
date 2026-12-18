import React, { useState } from 'react';
import { Bot, ChevronDown } from 'lucide-react';
import { ExpandableMessage } from '../ExpandableMessage/ExpandableMessage';
import { cn } from '../../../utils/classNames';

const TRANSCRIPT_PREVIEW_MAX_HEIGHT = 480;

export interface SharedTranscriptCardProps {
  content: string;

  agentName: string;

  messageCount?: number;

  defaultCollapsed?: boolean;

  renderBody?: (content: string) => React.ReactNode;
}

export const SharedTranscriptCard: React.FC<SharedTranscriptCardProps> = ({
  content,
  agentName,
  messageCount,
  defaultCollapsed = false,
  renderBody,
}) => {
  const [isOpen, setIsOpen] = useState(!defaultCollapsed);
  return (
    <details
      open={isOpen}
      onToggle={event => setIsOpen(event.currentTarget.open)}
      data-testid='shared-agent-transcript'
      className={cn(
        'group my-1 w-full overflow-hidden rounded-[10px] border border-border bg-background',
        !isOpen && 'max-w-[560px]',
      )}
    >
      <summary className='flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-foreground/3'>
        <span className='flex min-w-0 items-baseline gap-2'>
          <Bot size={15} className='shrink-0 self-center text-muted-foreground' />
          <span className='truncate'>Conversation with {agentName}</span>
          {typeof messageCount === 'number' ? (
            <span className='shrink-0 text-[13px] font-normal text-muted-foreground'>
              {messageCount} {messageCount === 1 ? 'message' : 'messages'}
            </span>
          ) : null}
        </span>
        <ChevronDown
          size={16}
          className='transition-transform group-open:rotate-180 text-muted-foreground'
        />
      </summary>
      {isOpen ? (
        <div className='border-t border-border px-3 py-2 text-sm'>
          <ExpandableMessage
            maxHeight={TRANSCRIPT_PREVIEW_MAX_HEIGHT}
            fadeColor='hsl(var(--background))'
          >
            {renderBody ? (
              renderBody(content)
            ) : (
              <pre className='whitespace-pre-wrap wrap-break-word font-sans text-sm text-foreground'>
                {content}
              </pre>
            )}
          </ExpandableMessage>
        </div>
      ) : null}
    </details>
  );
};
