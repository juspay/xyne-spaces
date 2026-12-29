import type { ComponentType, ReactElement, ReactNode } from 'react';
import type { PikaIconProps } from '@xyne/icons';
import { Button } from '../../components/ui/Button/Button';
import { cn } from '../../utils/classNames';
import { meetNotetakerFallbackTitle } from '../../utils/meetNotetaker';

export interface MeetCall {
  externalId: string;
  title?: string | null;
  roomLink?: string | null;
  callOrigin?: string | null;
  startsAt?: number | null;
  endsAt?: number | null;
  startedAt?: number | null;
  createdByUserId?: string | null;
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** A meeting counts as live (shows "Join now") this long before it starts. */
export const JOIN_EARLY = 5 * MIN;

export const titleOf = (call: MeetCall): string =>
  call.title || meetNotetakerFallbackTitle(call) || 'Google Meet';

export const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function dayLabel(ms: number, now: number): string {
  const startOfDay = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function MeetLogo({ className }: { className?: string }): ReactElement {
  return (
    <svg
      viewBox='0 0 87.5 72'
      aria-hidden='true'
      className={cn('h-3.5 w-[17px] shrink-0', className)}
    >
      <path fill='#00832d' d='M49.5 36l8.53 9.75 11.47 7.33 2-17.02-2-16.64-11.69 6.44z' />
      <path fill='#0066da' d='M0 51.5V66c0 3.315 2.685 6 6 6h14.5l3-10.96-3-9.54-9.95-3z' />
      <path fill='#e94235' d='M20.5 0L0 20.5l10.55 3 9.95-3 2.95-9.41z' />
      <path fill='#2684fc' d='M20.5 20.5H0v31h20.5z' />
      <path
        fill='#00ac47'
        d='M82.6 8.68L69.5 19.42v33.66l13.16 10.79c1.97 1.54 4.85.135 4.85-2.37V11c0-2.535-2.945-3.925-4.91-2.32zM49.5 36v15.5h-29V72h43c3.315 0 6-2.685 6-6V53.08z'
      />
      <path fill='#ffba00' d='M63.5 0h-43v20.5h29V36l20-16.57V6c0-3.315-2.685-6-6-6z' />
    </svg>
  );
}

export function JoinButton({
  call,
  className,
}: {
  call: MeetCall;
  className?: string;
}): ReactElement {
  return (
    <Button
      variant='secondary'
      size='sm'
      onClick={() => window.open(call.roomLink ?? '', '_blank', 'noopener,noreferrer')}
      className={cn('active:scale-[0.97] motion-reduce:active:scale-100', className)}
      data-track-category='meet-bot'
      data-track-name='meeting-join'
    >
      Join now
    </Button>
  );
}

export function SectionLabel({
  icon: Icon,
  children,
}: {
  icon: ComponentType<PikaIconProps>;
  children: ReactNode;
}): ReactElement {
  return (
    <h3 className='mb-1 mt-4 flex h-7 items-center gap-1.5 px-3 text-xs font-medium tracking-[0.48px] text-sidebar-foreground'>
      <Icon size={14} aria-hidden='true' className='shrink-0 text-muted-foreground' />
      {children}
    </h3>
  );
}
