import type { ReactElement } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';

const BUTTON =
  'flex size-8 items-center justify-center rounded-full border border-border bg-background text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring';

interface ScrollJumpButtonsProps {
  onScrollToTop?: (() => void) | undefined;
  onScrollToBottom?: (() => void) | undefined;
  trackCategory: string;
  topTrackName?: string;
  bottomTrackName: string;
}

export function ScrollJumpButtons({
  onScrollToTop,
  onScrollToBottom,
  trackCategory,
  topTrackName,
  bottomTrackName,
}: ScrollJumpButtonsProps): ReactElement | null {
  if (!onScrollToTop && !onScrollToBottom) return null;
  return (
    <div className='absolute right-4 bottom-4 z-50 flex flex-col gap-2'>
      {onScrollToTop ? (
        <button
          type='button'
          onClick={onScrollToTop}
          className={BUTTON}
          aria-label='Scroll to top'
          title='Scroll to top'
          data-track-category={trackCategory}
          data-track-name={topTrackName}
        >
          <ArrowUp className='size-4' aria-hidden='true' />
        </button>
      ) : null}
      {onScrollToBottom ? (
        <button
          type='button'
          onClick={onScrollToBottom}
          className={BUTTON}
          aria-label='Scroll to bottom'
          title='Scroll to bottom'
          data-track-category={trackCategory}
          data-track-name={bottomTrackName}
        >
          <ArrowDown className='size-4' aria-hidden='true' />
        </button>
      ) : null}
    </div>
  );
}
