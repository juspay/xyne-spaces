import type { ReactElement } from 'react';
import { AlertTriangle, CheckTickCircle, ClockDefault, MinusCircle, Spinner } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import type { Finding, Tone } from './auditResults.utils';

const ICONS: Record<Tone, { Icon: typeof Spinner; className: string }> = {
  waiting: { Icon: ClockDefault, className: 'text-muted-foreground' },
  running: { Icon: Spinner, className: 'animate-spin text-status-scheduled' },
  broken: { Icon: AlertTriangle, className: 'text-status-failure' },
  clean: { Icon: CheckTickCircle, className: 'text-status-success' },
  failed: { Icon: MinusCircle, className: 'text-status-pending' },
};

/** The icon of a finding. It never stands alone: words beside it say the same. */
export const FindingIcon = ({
  tone,
  className,
}: {
  tone: Tone;
  className?: string;
}): ReactElement => {
  const { Icon, className: iconClassName } = ICONS[tone];
  return <Icon className={cn('size-4 shrink-0', iconClassName, className)} aria-hidden />;
};

/** A finding with its icon. The words say it all: the colour is only on the icon. */
export const FindingText = ({ finding: { tone, text } }: { finding: Finding }): ReactElement => (
  <span className='flex min-w-0 items-start gap-1.5 text-sm text-foreground'>
    <FindingIcon tone={tone} className='mt-0.5' />
    <span className='min-w-0'>{text}</span>
  </span>
);
