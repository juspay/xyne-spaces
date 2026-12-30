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

/** A finding with its icon. The words say it all: the colour is only on the icon. */
export const FindingText = ({
  finding: { tone, text },
  className,
}: {
  finding: Finding;
  className?: string;
}): ReactElement => {
  const { Icon, className: iconClassName } = ICONS[tone];
  return (
    <span className={cn('flex min-w-0 items-start gap-1.5 text-sm text-foreground', className)}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', iconClassName)} aria-hidden />
      <span className='min-w-0'>{text}</span>
    </span>
  );
};
