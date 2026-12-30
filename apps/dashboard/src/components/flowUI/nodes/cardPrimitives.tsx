import React from 'react';
import { ChevronDown, MaximizeFourArrow } from '@xyne/icons';
import { cn } from '../../../utils/classNames';

export const CardShell: React.FC<{
  children: React.ReactNode;
  style?: React.CSSProperties | undefined;
  className?: string;
  testId?: string | undefined;
}> = ({ children, style, className, testId }) => (
  <section
    data-testid={testId}
    className={cn(
      'flow-artifact-wide flex w-full max-w-chat-card flex-col overflow-hidden rounded-xl border border-border bg-background',
      className,
    )}
    style={style}
  >
    {children}
  </section>
);

export const CARD_ICON_BUTTON =
  'shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground';

export const CardTitleIcon: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className='flex size-4 shrink-0 items-center justify-center text-muted-foreground'>
    {children}
  </span>
);

export const CardHeader: React.FC<{
  icon?: React.ReactNode;
  title: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  onExpand?: (() => void) | undefined;
  expandAriaLabel?: string;
  trackCategory?: string;
  trackName?: string;
  className?: string;
  wrapTitle?: boolean;
}> = ({
  icon,
  title,
  meta,
  actions,
  onExpand,
  expandAriaLabel = 'Expand',
  trackCategory = 'ARTIFACT_CARD',
  trackName = 'EXPAND_ARTIFACT',
  className,
  wrapTitle = false,
}) => {
  const content = (
    <>
      {icon && <CardTitleIcon>{icon}</CardTitleIcon>}
      <span
        className={cn(
          'min-w-0 font-medium text-foreground',
          wrapTitle ? 'wrap-break-word' : 'truncate',
        )}
      >
        {title}
      </span>
      {meta && (
        <span className='flex shrink-0 items-center gap-2 text-xs text-muted-foreground'>
          {meta}
        </span>
      )}
    </>
  );

  return (
    <div className={cn('flex min-h-6 items-center gap-1', className)}>
      {onExpand ? (
        <button
          type='button'
          onClick={onExpand}
          aria-label={expandAriaLabel}
          className='group/card-header -mx-1 flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 text-left text-sm leading-5 outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
          data-track-category={trackCategory}
          data-track-name={trackName}
        >
          {content}
          <span className='ml-auto flex shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/card-header:opacity-100 group-focus-visible/card-header:opacity-100 pointer-coarse:opacity-100'>
            <MaximizeFourArrow size={16} className='shrink-0' />
          </span>
        </button>
      ) : (
        <div className='flex min-w-0 flex-1 items-center gap-2 text-sm leading-5'>{content}</div>
      )}
      {actions && <div className='flex shrink-0 items-center gap-1'>{actions}</div>}
    </div>
  );
};

export const CardFooter: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className,
}) => (
  <div className={cn('flex items-center gap-2 border-t border-border px-4 py-2.5', className)}>
    {children}
  </div>
);

export const CARD_PRIMARY_BUTTON =
  'inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1.5 text-sm font-medium leading-[1.2] text-foreground transition-colors hover:bg-foreground/3 disabled:cursor-not-allowed disabled:opacity-60';

export const CARD_DESTRUCTIVE_BUTTON =
  'inline-flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-sm font-medium leading-[1.2] text-destructive transition-colors hover:bg-destructive/15 disabled:cursor-not-allowed disabled:opacity-60';

export const CARD_SECONDARY_BUTTON =
  'inline-flex items-center gap-1.5 rounded-lg border border-transparent px-2 py-1.5 text-sm font-medium leading-[1.2] text-muted-foreground transition-colors hover:bg-foreground/4 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60';

export const CardActions: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className,
}) => (
  <div className={cn('ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2', className)}>
    {children}
  </div>
);

export const CardFoldToggle: React.FC<{
  expanded: boolean;
  onToggle: () => void;
  collapsedLabel: string;
  trackCategory: string;
}> = ({ expanded, onToggle, collapsedLabel, trackCategory }) => (
  <button
    type='button'
    onClick={onToggle}
    aria-expanded={expanded}
    className='flex w-full items-center justify-center gap-1 border-t border-border py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/3 hover:text-foreground'
    data-track-category={trackCategory}
    data-track-name={expanded ? 'COLLAPSE_CARD' : 'EXPAND_CARD_INLINE'}
  >
    {expanded ? 'Show less' : collapsedLabel}
    <ChevronDown
      size={14}
      className={cn('shrink-0 transition-transform', expanded && 'rotate-180')}
    />
  </button>
);

export const CardFoldButton: React.FC<{
  expanded: boolean;
  onToggle: () => void;
  label: string;
  trackCategory: string;
}> = ({ expanded, onToggle, label, trackCategory }) => (
  <button
    type='button'
    onClick={onToggle}
    aria-expanded={expanded}
    aria-label={expanded ? `Hide ${label}` : `Show ${label}`}
    title={expanded ? `Hide ${label}` : `Show ${label}`}
    className='flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/4 hover:text-foreground focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring'
    data-track-category={trackCategory}
    data-track-name={expanded ? 'COLLAPSE_CARD' : 'EXPAND_CARD_INLINE'}
  >
    <ChevronDown
      size={16}
      className={cn('shrink-0 transition-transform', expanded && 'rotate-180')}
    />
  </button>
);

export type StatusChipTone = 'approved' | 'muted' | 'rejected';

export const StatusChip: React.FC<{ label: string; tone?: StatusChipTone }> = ({
  label,
  tone = 'approved',
}) => (
  <span className='flex h-[18px] items-center'>
    <span
      className={cn(
        'rounded px-1 py-px text-xs font-medium leading-[18px] tracking-[0.2px]',
        tone === 'muted' && 'bg-muted text-muted-foreground',
        tone === 'rejected' && 'bg-destructive/10 text-destructive',
        tone === 'approved' && 'bg-(--plan-chip-approved-bg) text-(--plan-chip-approved-fg)',
      )}
    >
      {label}
    </span>
  </span>
);

/**
 * Small muted audit line for a card footer — "Created by @name · 2 mins ago".
 *
 * Takes children rather than a string so the actor can render as a mention
 * (styled `@handle`) inside otherwise-muted prose. `truncate` keeps a long name
 * on one line instead of wrapping the footer.
 */
export const AuditLine: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className='truncate text-xs leading-[1.2] text-muted-foreground'>{children}</span>
);

/** An `@handle` in the mention colour — the same treatment the agent's slug gets. */
export const Mention: React.FC<{ handle: string }> = ({ handle }) => (
  <span className='text-blue-500 dark:text-blue-400'>@{handle.replace(/^@+/, '')}</span>
);

/**
 * Format an ISO decision timestamp for an audit footer. Relative within the
 * first day ("just now", "5 mins ago", "1 hr ago"); absolute after 24h, e.g.
 * "Jul 26, 2:34 PM". Returns null for a missing/invalid value so callers omit
 * the "· <time>" suffix.
 */
export const formatDecisionTime = (iso?: string): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;

  // Relative for the first day; a future timestamp (clock skew) falls through
  // to the absolute format rather than showing a negative "ago".
  const diffMs = Date.now() - d.getTime();
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  if (diffMs >= 0 && diffMs < ONE_DAY_MS) {
    const mins = Math.floor(diffMs / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} ${mins === 1 ? 'min' : 'mins'} ago`;
    const hrs = Math.floor(mins / 60);
    return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'} ago`;
  }

  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
};

/** Join an audit label with its (optional) decision time. */
export const withDecisionTime = (label: string, iso?: string): string => {
  const t = formatDecisionTime(iso);
  return t ? `${label} · ${t}` : label;
};
