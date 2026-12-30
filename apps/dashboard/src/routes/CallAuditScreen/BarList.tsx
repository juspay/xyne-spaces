import { useState, type ReactElement, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { usePlatform } from '@/hooks/usePlatform';
import { cn } from '@/utils/classNames';
import { ALL_CALLS } from './auditResults.utils';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

/** How many bars are shown until the rest is asked for. */
const FIRST = 3;

interface Bar {
  /** What the list of calls shows once this is picked. */
  shows: string;
  name: ReactNode;
  count: number;
  /** As many as would fill the bar. */
  total: number;
  /** What follows the count, as in "calls". */
  unit: string;
}

interface BarListProps {
  bars: Bar[];
  /** What the bars are of, as in "rules". */
  noun: string;
  show: string;
  onShow: (show: string) => void;
}

/** Names with a bar and a number each. Picking one lists its calls. */
export const BarList = ({ bars, noun, show, onShow }: BarListProps): ReactElement => {
  const { isMobile } = usePlatform();
  const [showsAll, setShowsAll] = useState(false);

  return (
    <>
      <ul>
        {(showsAll ? bars : bars.slice(0, FIRST)).map(({ shows, name, count, total, unit }) => (
          <li key={shows}>
            <button
              type='button'
              aria-pressed={shows === show}
              // Picking it again lists all calls again.
              onClick={() => onShow(shows === show ? ALL_CALLS : shows)}
              className={cn(
                'group/bar grid w-full cursor-pointer items-center gap-x-6 gap-y-1.5 px-4 py-2 text-left text-sm text-foreground outline-hidden transition-colors md:grid-cols-2',
                'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted',
                !isMobile && 'hover:bg-accent/50',
              )}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name={`Show_Calls_Of: ${noun}`}
            >
              <span className='flex min-w-0 items-center gap-2'>{name}</span>
              <span className='flex min-w-0 items-center gap-3'>
                <span className='h-2 flex-1 overflow-hidden rounded-full bg-border' aria-hidden>
                  <span
                    className={cn(
                      'block h-full rounded-full bg-status-failure',
                      count > 0 && 'min-w-1',
                    )}
                    style={{ width: `${(count / total) * 100}%` }}
                  />
                </span>
                <span className='w-24 shrink-0 whitespace-nowrap text-right tabular-nums text-muted-foreground group-aria-pressed/bar:text-foreground'>
                  <span className='font-medium text-foreground'>{count}</span> {unit}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {bars.length > FIRST && (
        <Button
          type='button'
          variant='ghost'
          size='sm'
          className='ml-1 self-start text-muted-foreground'
          aria-expanded={showsAll}
          onClick={() => setShowsAll(!showsAll)}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name={`Toggle_All: ${noun}`}
        >
          {showsAll ? 'Show fewer' : `Show all ${bars.length} ${noun}`}
        </Button>
      )}
    </>
  );
};
