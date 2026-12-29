import { useState, type ReactElement } from 'react';
import { CopyDefault, DownloadBarDown, Share01, ThreeDotsMenuHorizontal } from '@xyne/icons';
import { Button } from '../../components/ui/Button/Button';
import { Dialog } from '../../components/ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { useAuth } from '../../hooks/useAuth';
import {
  copyCallTranscript,
  downloadCallTranscript,
} from '../../services/Call/callTranscriptActions';
import { cn } from '../../utils/classNames';
import { CallShareModal } from '../CallDetailScreen/CallShareModal';

export interface MeetingActionsCall {
  externalId: string;
  createdByUserId?: string | null;
}

const ITEM = 'gap-2 rounded-lg';

/**
 * A meeting row's "…" menu. The row needs `group` and `relative`: the trigger floats over the
 * row's right edge instead of taking a column, and shows on hover, keyboard focus or while open.
 * The row makes room for it (Past calls slides its time aside).
 * No download-recording or delete yet: those endpoints don't accept Meet bot calls.
 */
export function MeetingActionsMenu({
  call,
  className,
}: {
  call: MeetingActionsCall;
  className?: string;
}): ReactElement {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  // Same rule as the call page: only whoever made the call can post it to a channel.
  const canShare = !!user?.id && user.id === call.createdByUserId;

  return (
    <>
      <div
        className={cn(
          'pointer-events-none absolute inset-y-0 right-0 z-10 flex items-center pr-1.5 opacity-0 transition-opacity duration-150 ease-out',
          'group-has-focus-visible:pointer-events-auto group-has-focus-visible:opacity-100 group-has-data-[state=open]:pointer-events-auto group-has-data-[state=open]:opacity-100 [@media(hover:hover)]:group-hover:pointer-events-auto [@media(hover:hover)]:group-hover:opacity-100',
          className,
        )}
      >
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant='ghost'
              size='iconSm'
              aria-label='Meeting actions'
              className='size-7 shrink-0 rounded-md text-muted-foreground hover:bg-background hover:text-foreground data-[state=open]:bg-background data-[state=open]:text-foreground'
              data-track-category='meet-bot'
              data-track-name='meeting-actions'
            >
              <ThreeDotsMenuHorizontal size={14} aria-hidden='true' />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='w-48 rounded-xl'>
            {canShare && (
              <>
                <DropdownMenuItem
                  className={ITEM}
                  onSelect={() => setSharing(true)}
                  data-track-category='meet-bot'
                  data-track-name='meeting-share'
                >
                  <Share01 size={14} className='shrink-0' aria-hidden='true' />
                  <span className='flex-1'>Share...</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              className={ITEM}
              onSelect={() => void downloadCallTranscript(call.externalId)}
              data-track-category='meet-bot'
              data-track-name='meeting-download-transcript'
            >
              <DownloadBarDown size={16} className='shrink-0' aria-hidden='true' />
              <span className='flex-1'>Download transcript</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className={ITEM}
              onSelect={() => void copyCallTranscript(call.externalId)}
              data-track-category='meet-bot'
              data-track-name='meeting-copy-transcript'
            >
              <CopyDefault size={16} className='shrink-0' aria-hidden='true' />
              <span className='flex-1'>Copy transcript</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {sharing && call.createdByUserId && (
        <Dialog
          open
          onOpenChange={next => !next && setSharing(false)}
          title='Post to channel'
          onOpenAutoFocus={event => event.preventDefault()}
        >
          <CallShareModal
            externalId={call.externalId}
            createdByUserId={call.createdByUserId}
            onClose={() => setSharing(false)}
          />
        </Dialog>
      )}
    </>
  );
}
