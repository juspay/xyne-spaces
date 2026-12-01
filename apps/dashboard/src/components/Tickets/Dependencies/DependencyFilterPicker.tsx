import type { ReactElement } from 'react';
import { CheckTickSingle as Check } from '@xyne/icons';
import { cn } from '../../../utils/classNames';
import { DEPENDENCY_FILTER_OPTIONS, type DependencyFilterControl } from './dependencyFilterOptions';

interface Props {
  control: DependencyFilterControl;
  onClose: () => void;
}

/** The value picker of the Dependencies filter chip: one choice at a time. */
export const DependencyFilterPicker = ({ control, onClose }: Props): ReactElement => (
  <div
    className='w-72 overflow-hidden rounded-lg border border-border bg-background py-1 shadow-lg'
    data-testid='dependency-filter-picker'
  >
    {DEPENDENCY_FILTER_OPTIONS.map(option => {
      const selected = control.value === option.value;
      return (
        <button
          key={option.value}
          type='button'
          className={cn(
            'flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted/60',
            selected && 'bg-muted/40',
          )}
          data-track-category='Dependencies'
          data-track-name='SetDependencyFilter'
          data-track-metadata={JSON.stringify({ filter: option.value })}
          onClick={() => {
            control.onChange(selected ? null : option.value);
            onClose();
          }}
        >
          <span className='flex min-w-0 flex-1 flex-col'>
            <span className='text-[13px] text-foreground'>{option.label}</span>
            <span className='text-[11px] text-muted-foreground'>{option.hint}</span>
          </span>
          {selected && <Check className='size-4 shrink-0 text-foreground' />}
        </button>
      );
    })}
  </div>
);
