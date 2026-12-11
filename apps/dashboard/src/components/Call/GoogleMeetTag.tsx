import type { FC } from 'react';
import { VideoCallDefault } from '@xyne/icons';
import { cn } from '../../utils/classNames';

/** Marks a call as a Google Meet that Xyne Automatic took notes in, right of its title. */
export const GoogleMeetTag: FC<{ className?: string }> = ({ className }) => (
  <span
    className={cn(
      'inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 py-px text-[10px] font-semibold text-muted-foreground',
      className,
    )}
  >
    <VideoCallDefault className='size-2.5' />
    Google Meet
  </span>
);
