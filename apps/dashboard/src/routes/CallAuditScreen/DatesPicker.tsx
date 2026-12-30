import { useState, type ReactElement } from 'react';
import { isSameDay } from 'date-fns';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import {
  CalendarView,
  formatShortDate,
  matchPreset,
  REPORTING_PRESETS,
  type DateRangeValue,
} from '@/components/ui/DateRangeFilter/DateRangeFilter';
import { Popover } from '@/components/ui/Popover';
import { usePlatform } from '@/hooks/usePlatform';
import { cn } from '@/utils/classNames';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

interface DatesPickerProps {
  /** Null while no dates are picked. */
  dates: DateRangeValue | null;
  onChange: (dates: DateRangeValue) => void;
}

const daysText = ({ startDate, endDate }: DateRangeValue): string =>
  isSameDay(startDate, endDate)
    ? formatShortDate(startDate)
    : `${formatShortDate(startDate)} – ${formatShortDate(endDate)}`;

/**
 * Picks whole days: a preset, or a first and a last day. Like the picker of Desk Metrics, but with the
 * calendar beside the presets: under them, it would not fit below a field in the middle of a page.
 */
export const DatesPicker = ({ dates, onChange }: DatesPickerProps): ReactElement => {
  const [isOpen, setIsOpen] = useState(false);
  const { isMobile } = usePlatform();
  const preset = dates && matchPreset(dates, REPORTING_PRESETS);
  const picked = dates && (preset ?? daysText(dates));

  const handlePick = (range: DateRangeValue): void => {
    onChange(range);
    setIsOpen(false);
  };

  return (
    <Popover
      open={isOpen}
      onOpenChange={setIsOpen}
      align='start'
      className='flex max-h-(--radix-popover-content-available-height) flex-col overflow-y-auto rounded-xl border-border p-0 md:flex-row'
      trigger={
        <Button
          type='button'
          variant='outline'
          className={cn(
            'w-full justify-between border-input bg-transparent px-3 font-normal',
            !picked && 'text-muted-foreground',
          )}
          aria-label={`Dates: ${picked ?? 'none'}`}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Open_Dates'
        >
          <span className='truncate'>{picked ?? 'Pick dates'}</span>
          <ChevronDown className='size-4 opacity-50' aria-hidden />
        </Button>
      }
    >
      <div className='grid shrink-0 grid-cols-2 content-start border-border p-1 max-md:border-b md:w-36 md:grid-cols-1 md:border-r'>
        {REPORTING_PRESETS.map(({ label, getValue }) => (
          <button
            key={label}
            type='button'
            aria-pressed={label === preset}
            onClick={() => handlePick(getValue())}
            className={cn(
              'rounded-sm px-2 py-1.5 text-left text-sm',
              !isMobile && 'hover:bg-accent hover:text-accent-foreground',
              label === preset && 'bg-accent font-medium text-accent-foreground',
            )}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Pick_Dates_Preset'
          >
            {label}
          </button>
        ))}
      </div>
      <div>
        {/* Without the days of a preset, it opens on this month: the first of them can be months ago. */}
        <CalendarView range={preset ? null : dates} onSelect={handlePick} />
        <p className='px-4 pb-3 text-xs text-muted-foreground'>
          Pick the first day, then the last day.
        </p>
      </div>
    </Popover>
  );
};
