import type { ReactElement } from 'react';
import { CheckTickSingle } from '@xyne/icons';
import { cn } from '../../../utils/classNames';
import { dueInfo } from './useTaskSheet';

/** The sheet's list row: the Meet Bot sidebar's row, on the main panel's surface. */
export const ROW =
  'rounded-[10px] transition-colors duration-150 [@media(hover:hover)]:hover:bg-accent/60';

/** When an action is due; red once it's today or late. */
export function Due({ due, className }: { due: number | null; className?: string }): ReactElement {
  const { label, urgent } = dueInfo(due);
  return (
    <span
      className={cn(
        'shrink-0 text-xs tabular-nums',
        urgent ? 'font-medium text-destructive' : 'text-muted-foreground',
        className,
      )}
    >
      {label}
    </span>
  );
}

/** The round "done" check on an action. */
export function TaskCheck({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
}): ReactElement {
  return (
    <button
      type='button'
      role='checkbox'
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      // The 18px circle sits in a 28px hit area.
      className='group/check -m-[5px] grid size-7 shrink-0 place-items-center rounded-full outline-hidden'
      data-track-category='meet-bot'
      data-track-name='task-toggle-done'
    >
      <span
        className={cn(
          'grid size-[18px] place-items-center rounded-full border-[1.5px] transition-[background-color,border-color,transform] duration-150 ease-out group-focus-visible/check:ring-[3px] group-focus-visible/check:ring-ring/50 group-active/check:scale-[0.9] motion-reduce:group-active/check:scale-100',
          checked
            ? 'border-foreground bg-foreground text-background'
            : 'border-xyne-border-strong [@media(hover:hover)]:group-hover/check:border-foreground',
        )}
      >
        <CheckTickSingle
          size={12}
          aria-hidden='true'
          className={cn(
            'transition-[opacity,transform] duration-150 ease-out',
            checked ? 'opacity-100' : 'scale-75 opacity-0',
          )}
        />
      </span>
    </button>
  );
}

/** A person's initial, for attendees who have no account to load an avatar from. */
export function Initials({ name, className }: { name: string; className?: string }): ReactElement {
  return (
    <span
      title={name}
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold',
        name === 'You' ? 'bg-foreground text-background' : 'bg-secondary text-foreground',
        className,
      )}
    >
      {name[0]}
    </span>
  );
}
