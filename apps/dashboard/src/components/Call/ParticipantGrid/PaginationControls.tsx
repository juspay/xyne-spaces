import { ChevronLeft, ChevronRight, ChevronUp, ChevronDown } from 'lucide-react';
import { cn } from '../../../utils/classNames';
import { Button } from '@/components/ui/Button';

interface PaginationControlsProps {
  currentPage: number;
  totalPageCount: number;
  onNextPage: () => void;
  onPrevPage: () => void;
  compact?: boolean;
  vertical?: boolean;
}

export function PaginationControls({
  currentPage,
  totalPageCount,
  onNextPage,
  onPrevPage,
  compact = false,
  vertical = false,
}: PaginationControlsProps): React.ReactElement | null {
  if (totalPageCount <= 1) return null;

  const PrevIcon = vertical ? ChevronUp : ChevronLeft;
  const NextIcon = vertical ? ChevronDown : ChevronRight;

  return (
    <>
      {currentPage > 0 && (
        <Button
          variant='outline'
          size={compact ? 'iconSm' : 'icon'}
          onClick={onPrevPage}
          className={cn(
            'absolute z-10 rounded-full backdrop-blur-xs',
            compact && 'size-6',
            vertical ? 'left-1/2 -translate-x-1/2 top-2' : 'left-2 top-1/2 -translate-y-1/2',
          )}
          aria-label={vertical ? 'Previous page (up)' : 'Previous page (left)'}
          data-track-category='CALLS'
          data-track-name='Pagination_Prev'
          data-track-metadata={JSON.stringify({ currentPage, totalPages: totalPageCount })}
        >
          <PrevIcon className={compact ? 'size-4 w-4 h-4' : 'w-5 h-5'} />
        </Button>
      )}
      {currentPage < totalPageCount - 1 && (
        <Button
          variant='outline'
          size={compact ? 'iconSm' : 'icon'}
          onClick={onNextPage}
          className={cn(
            'absolute z-10 rounded-full backdrop-blur-xs',
            compact && 'size-6',
            vertical ? 'left-1/2 -translate-x-1/2 bottom-2' : 'right-2 top-1/2 -translate-y-1/2',
          )}
          aria-label={vertical ? 'Next page (down)' : 'Next page (right)'}
          data-track-category='CALLS'
          data-track-name='Pagination_Next'
          data-track-metadata={JSON.stringify({ currentPage, totalPages: totalPageCount })}
        >
          <NextIcon className={compact ? 'size-4 w-4 h-4' : 'w-5 h-5'} />
        </Button>
      )}
    </>
  );
}
