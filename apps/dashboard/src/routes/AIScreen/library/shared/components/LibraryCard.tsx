import { type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { Skeleton } from '@xyne/ui/components/skeleton';
import { Tooltip } from '@/components/ui/Tooltip/Tooltip';

const getInitials = (name: string): string => {
  const words = name.trim().split(/\s+/);
  if (words.length >= 2) {
    return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
};
const TILE_SIZE = { sm: 'size-8', md: 'size-10', lg: 'size-20 rounded-xl text-base' } as const;

export function LibraryIconTile({
  name,
  color,
  size = 'sm',
  children,
}: {
  name?: string;
  color?: string;
  size?: keyof typeof TILE_SIZE;
  children?: ReactNode;
}): ReactElement {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-lg text-sm font-medium shadow-xs',
        TILE_SIZE[size],

        color ? 'text-white' : 'border border-border bg-card text-muted-foreground',
      )}
      style={color ? { backgroundColor: color } : undefined}
      aria-hidden='true'
    >
      {children ?? (name ? getInitials(name) : null)}
    </span>
  );
}

export function LibraryStatusDot({
  enabled,
  enabledLabel,
  disabledLabel,
}: {
  enabled: boolean;
  enabledLabel: string;
  disabledLabel: string;
}): ReactElement {
  return (
    <Tooltip side='top' content={enabled ? enabledLabel : disabledLabel}>
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          enabled ? 'bg-emerald-500' : 'bg-amber-500',
        )}
      />
    </Tooltip>
  );
}

export interface LibraryCardProps {
  /** Where the card opens. Omit for a card with nowhere to go (an archived app,
   *  whose page answers "not found"): it then renders as a plain block. */
  to?: string | undefined;
  testId?: string;
  icon: ReactNode;
  name: string;
  meta?: ReactNode | string | undefined;
  statusDot?: ReactNode;
  /** A status pill shown after the name. */
  badge?: ReactNode;
  description?: string | undefined;
  /**
   * Replaces the description line when a tab needs more than text there — the
   * apps tab puts an avatar and the creator's name on it. A slot rather than
   * widening `description` to ReactNode: the description renders inside a <p>
   * with truncation, which is wrong markup for an element containing an avatar.
   */
  footer?: ReactNode;
  dimmed?: boolean;
  /** Opens something in place (a dialog) instead of navigating; shows a chevron. */
  onClick?: (() => void) | undefined;
  /** Analytics name for `onClick` cards. */
  trackName?: string;
}

export function LibraryCard({
  to,
  testId,
  icon,
  name,
  meta,
  statusDot,
  badge,
  description,
  footer,
  dimmed = false,
  onClick,
  trackName,
}: LibraryCardProps): ReactElement {
  const className = cn(
    'flex items-start gap-3 overflow-hidden rounded-[20px] border border-border bg-background p-4 transition-colors',
    (to || onClick) && 'hover:bg-muted/40',
    dimmed && 'opacity-60',
  );
  const body = (
    <>
      {icon}
      <div className='flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden'>
        <div className='flex min-w-0 items-center gap-2'>
          <span className='truncate text-sm font-medium leading-[22px] text-foreground'>
            {name}
          </span>
          {meta ? (
            typeof meta === 'string' ? (
              <span className='shrink-0 whitespace-nowrap text-xs leading-[22px] text-foreground/80 opacity-70'>
                {meta}
              </span>
            ) : (
              meta
            )
          ) : null}
          {statusDot}
          {badge}
        </div>
        {footer ?? (
          <p className='truncate text-sm leading-5 text-foreground/60'>
            {description || 'No description added'}
          </p>
        )}
      </div>
      {onClick && (
        <ChevronRight className='size-4 shrink-0 self-center text-muted-foreground' aria-hidden />
      )}
    </>
  );
  if (onClick) {
    return (
      <button
        type='button'
        onClick={onClick}
        data-testid={testId}
        data-track-category='Claw Agents'
        data-track-name={trackName ?? 'Library card'}
        className={cn(className, 'w-full text-left')}
      >
        {body}
      </button>
    );
  }
  return to ? (
    <Link to={to} data-testid={testId} className={className}>
      {body}
    </Link>
  ) : (
    <div data-testid={testId} className={className}>
      {body}
    </div>
  );
}

export function LibraryCardSkeleton(): ReactElement {
  return (
    <div className='flex items-start gap-3 rounded-[20px] border border-border bg-background p-4'>
      <Skeleton className='size-8 shrink-0 rounded-lg' />

      <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <div className='flex min-h-[22px] items-center'>
          <Skeleton className='h-3.5 w-32' />
        </div>
        <div className='flex h-5 items-center'>
          <Skeleton className='h-3 w-full max-w-52' />
        </div>
      </div>
    </div>
  );
}
