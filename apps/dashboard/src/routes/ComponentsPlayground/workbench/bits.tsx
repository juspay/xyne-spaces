import { ReactElement, ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@xyne/ui/components/tooltip';
import { cn } from '@/utils/classNames';
import type { ChangeKind, DecisionRef, StoryStatus } from '../stories/types';

/** Small shared pieces of the workbench: change-kind dots, decision chips, section labels. */

export const KIND_META: Record<ChangeKind, { label: string; dot: string; hint: string }> = {
  look: {
    label: 'Looks different',
    dot: 'bg-status-pending',
    hint: 'It looks different after the migration.',
  },
  logic: {
    label: 'Works differently',
    dot: 'bg-status-scheduled',
    hint: 'Same look; it behaves differently (keyboard, focus, analytics, timing).',
  },
  none: {
    label: 'No visible change',
    dot: 'bg-muted-foreground/40',
    hint: 'Moved onto the package with nothing visible or behavioural changed.',
  },
  undecided: {
    label: 'Waiting on a decision',
    dot: 'border border-status-pending bg-transparent',
    hint: 'How these sites move waits on a call that has not been made yet.',
  },
};

export const STATUS_LABEL: Record<StoryStatus, string> = {
  migrated: 'Migrated',
  migrating: 'Migrating',
  planned: 'Planned',
};

export const KindDot = ({
  kind,
  className,
}: {
  kind: ChangeKind;
  className?: string;
}): ReactElement => (
  <span
    aria-hidden
    className={cn('inline-block size-2 shrink-0 rounded-full', KIND_META[kind].dot, className)}
  />
);

export const KindTag = ({ kind }: { kind: ChangeKind }): ReactElement => (
  <Tooltip>
    <TooltipTrigger
      render={
        <span className='inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-foreground' />
      }
    >
      <KindDot kind={kind} />
      {KIND_META[kind].label}
    </TooltipTrigger>
    <TooltipContent>{KIND_META[kind].hint}</TooltipContent>
  </Tooltip>
);

/** A decision id with its plain note on hover. */
export const DecisionChip = ({ decision }: { decision: DecisionRef }): ReactElement => (
  <Tooltip>
    <TooltipTrigger
      className={cn(
        'inline-flex cursor-help items-center gap-1 rounded-md border px-1.5 py-px font-mono text-[11px] outline-hidden focus-visible:ring-2 focus-visible:ring-ring/50',
        decision.state === 'open'
          ? 'border-status-pending/50 text-status-pending'
          : 'border-border text-foreground',
      )}
    >
      {decision.id}
      <span className='font-sans text-muted-foreground'>
        {decision.state === 'open' ? 'open' : 'decided'}
      </span>
    </TooltipTrigger>
    <TooltipContent className='max-w-72'>{decision.note}</TooltipContent>
  </Tooltip>
);

/** The decision chip followed by its plain note, for places with room to say it outright. */
export const DecisionNote = ({ decision }: { decision: DecisionRef }): ReactElement => (
  <span className='flex flex-col items-start gap-1.5'>
    <DecisionChip decision={decision} />
    <span className='text-muted-foreground'>{decision.note}</span>
  </span>
);

export const Field = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement => (
  <div className='flex flex-col gap-1'>
    <span className='text-[11px] font-medium tracking-wide text-muted-foreground uppercase'>
      {label}
    </span>
    <div className='text-sm leading-relaxed text-foreground'>{children}</div>
  </div>
);

/** The leading count of a sites value ("428 (154 explicit…)" → "428"), or null when there is none. */
export const shortSites = (sites: number | string): string | null => {
  if (typeof sites === 'number') return String(sites);
  return /^[~≈]?\d[\d,]*\+?/.exec(sites.trim())?.[0] ?? null;
};

/** The full sites value as a phrase: "41 sites", or the recorded text as it is. */
export const sitesPhrase = (sites: number | string): string =>
  typeof sites === 'number' ? `${sites} site${sites === 1 ? '' : 's'}` : sites;

export const Empty = ({ children }: { children: ReactNode }): ReactElement => (
  <p className='px-1 py-6 text-center text-sm text-muted-foreground'>{children}</p>
);
