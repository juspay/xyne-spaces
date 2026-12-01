import type { ReactElement } from 'react';
import { ArrowUp, ClockDefault, MultipleCrossCancelDefault } from '@xyne/icons';

export function ComposerQueuedMessage({
  text,
  attachmentCount,
  onSendNow,
  onRemove,
}: {
  text: string;
  attachmentCount: number;
  onSendNow: () => void;
  onRemove: () => void;
}): ReactElement {
  const files =
    attachmentCount > 0 ? ` · ${attachmentCount} file${attachmentCount === 1 ? '' : 's'}` : '';
  return (
    <div
      className='flex min-w-0 items-center gap-2 py-1 ps-2.5 pe-1 text-sm'
      data-composer-queued=''
      role='status'
    >
      <ClockDefault className='size-4 shrink-0 text-muted-foreground' aria-hidden />
      <span className='shrink-0 text-muted-foreground'>Queued</span>
      <span className='min-w-0 flex-1 truncate text-foreground' title={text}>
        {text}
        {files && <span className='text-muted-foreground'>{files}</span>}
      </span>
      <button
        type='button'
        onClick={onSendNow}
        className='flex h-7 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-medium text-foreground transition-colors [@media(hover:hover)]:hover:bg-background/75'
        title='Stop the current reply and send this now'
        data-track-category='XyneAI'
        data-track-name='SEND_QUEUED_NOW'
      >
        <ArrowUp className='size-3.5' aria-hidden />
        Send now
      </button>
      <button
        type='button'
        onClick={onRemove}
        aria-label='Remove queued message'
        title='Remove queued message'
        className='grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors [@media(hover:hover)]:hover:bg-background/75 [@media(hover:hover)]:hover:text-foreground'
        data-track-category='XyneAI'
        data-track-name='REMOVE_QUEUED_MESSAGE'
      >
        <MultipleCrossCancelDefault className='size-4' aria-hidden />
      </button>
    </div>
  );
}
