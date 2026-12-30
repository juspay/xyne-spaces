import type { ReactElement } from 'react';
import { usePlatform } from '@/hooks/usePlatform';
import { cn } from '@/utils/classNames';
import { ALL_CALLS, RESULTS, type Split } from './auditResults.utils';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { FindingIcon } from './FindingText';

/** Two by two on a phone, with lines between them. In one row from md up. */
const TILE =
  'flex cursor-pointer flex-col border-border px-4 py-2.5 text-left text-sm text-muted-foreground outline-hidden transition-colors even:border-l focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:text-foreground max-md:nth-[n+3]:border-t md:nth-3:border-l';

interface CallFiltersProps {
  split: Split;
  show: string;
  onShow: (show: string) => void;
}

/** What the audit came to: how many calls have each result. Picking a number lists only those. */
export const CallFilters = ({ split, show, onShow }: CallFiltersProps): ReactElement => {
  const { isMobile } = usePlatform();

  const renderTile = (
    key: string,
    label: string,
    count: number,
    icon?: ReactElement,
  ): ReactElement => (
    <button
      key={key}
      type='button'
      aria-pressed={key === show}
      onClick={() => onShow(key)}
      className={cn(TILE, !isMobile && 'hover:bg-accent/50')}
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name={`Show_Calls: ${key}`}
    >
      <span className='flex items-center gap-1.5 text-xl font-semibold tabular-nums text-foreground md:text-2xl'>
        {count}
        {icon}
      </span>
      <span>{label}</span>
    </button>
  );

  return (
    <div
      role='group'
      aria-label='Calls to list'
      className='grid grid-cols-2 overflow-hidden rounded-lg border border-border md:grid-cols-4'
    >
      {renderTile(ALL_CALLS, 'All calls', split.total)}
      {RESULTS.map(({ key, label }) =>
        renderTile(
          key,
          label,
          split[key],
          <FindingIcon
            tone={key}
            className={cn('size-4.5', split[key] === 0 && 'text-muted-foreground')}
          />,
        ),
      )}
    </div>
  );
};
