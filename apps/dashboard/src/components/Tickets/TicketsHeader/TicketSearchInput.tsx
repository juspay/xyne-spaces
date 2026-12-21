import { ReactElement, useEffect, useRef } from 'react';
import { SearchDefault as Search } from '@xyne/icons';
import { cn } from '../../../utils/classNames';
import { Tooltip } from '../../ui/Tooltip';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/Toggle';

const TURN_ON_EXACT_SEARCH = 'Match the exact phrase';
const TURN_OFF_EXACT_SEARCH = 'Match every word, any order';

interface TicketSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  isExactSearch: boolean;
  onExactSearchChange: (exact: boolean) => void;
  className?: string;
}

export const TicketSearchInput = ({
  value,
  onChange,
  isExactSearch,
  onExactSearchChange,
  className = 'min-w-[96px] max-w-[220px] flex-[0_1_220px]',
}: TicketSearchInputProps): ReactElement => {
  const searchRef = useRef<HTMLInputElement>(null);
  const pendingCaretRef = useRef(false);
  useEffect(() => {
    if (!pendingCaretRef.current || value !== '""') return;
    pendingCaretRef.current = false;
    searchRef.current?.focus();
    searchRef.current?.setSelectionRange(1, 1);
  }, [value]);

  return (
    <div
      className={cn(
        'flex h-[30px] items-center gap-2 rounded-lg border px-2.5 text-muted-foreground/80 transition-colors focus-within:border-muted-foreground/40 hover:border-muted-foreground/40',
        value ? 'border-muted-foreground/40' : 'border-border',
        className,
      )}
    >
      <Search className='size-[14px] shrink-0' />
      <input
        ref={searchRef}
        type='text'
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder='Search'
        aria-label='Search Tickets'
        className='min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-hidden placeholder:text-muted-foreground/60'
        data-track-category='Tickets'
        data-track-name='SearchTickets'
      />
      {value && (
        <Button
          className='text-[13px]'
          variant='ghost'
          size='inline'
          type='button'
          onClick={() => onChange('')}
          aria-label='Clear search'
          data-track-category='Tickets'
          data-track-name='ClearTicketSearch'
        >
          ×
        </Button>
      )}
      <Tooltip content={isExactSearch ? TURN_OFF_EXACT_SEARCH : TURN_ON_EXACT_SEARCH}>
        <Toggle
          pressed={isExactSearch}
          onClick={() => {
            const next = !isExactSearch;
            pendingCaretRef.current = next && !value.trim();
            onExactSearchChange(next);
            searchRef.current?.focus();
          }}
          size='xs'
          label='Exact search'
          track={{
            category: 'Tickets',
            name: 'ToggleExactTicketSearch',
            label: isExactSearch ? TURN_OFF_EXACT_SEARCH : TURN_ON_EXACT_SEARCH,
            metadata: JSON.stringify({ exact: !isExactSearch }),
          }}
          className='shrink-0'
        >
          &quot;ab&quot;
        </Toggle>
      </Tooltip>
    </div>
  );
};
