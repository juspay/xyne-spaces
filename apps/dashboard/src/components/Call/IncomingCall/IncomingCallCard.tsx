import { AlertTriangle, BellOff } from 'lucide-react';
import { useRef } from 'react';
import type { ReactElement } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import { cn } from '../../../utils/classNames';
import { IncomingCallActions } from './IncomingCallActions';
import { IncomingCallContextLine } from './IncomingCallContextLine';
import { IncomingCallIdentity } from './IncomingCallIdentity';
import {
  IncomingCallCameraPreview,
  IncomingCallMediaToggles,
  type IncomingCallMediaState,
} from './IncomingCallMediaToggles';
import type { IncomingCallViewModel } from './IncomingCallCard.types';

export interface IncomingCallCardProps {
  vm: IncomingCallViewModel;
  onAccept: () => void;
  onReject: () => void;
  media?: IncomingCallMediaState;
  /**
   * Render into this element instead of the page: the desktop app's floating
   * incoming-call window. There the card stands alone, without the dimmed
   * backdrop or the modal behaviour that only make sense over the app.
   */
  container?: HTMLElement;
}

/**
 * The ringing card, on the shared `Dialog`. It stays a centred 384px card on phones (`mobileVariant`
 * keeps it out of the bottom sheet) and fades and zooms in with the package entry.
 *
 * Everything it renders comes from `vm` — no Zero, no XState, no router — which
 * is what lets `IncomingCallCard.dev.tsx` render every state from fixtures.
 */
export function IncomingCallCard({
  vm,
  onAccept,
  onReject,
  media,
  container,
}: IncomingCallCardProps): ReactElement {
  const isFloating = !!container;
  const declineRef = useRef<HTMLButtonElement>(null);

  return (
    // Non-modal when floating: no backdrop, and no focus trap or scroll lock reaching into the
    // app's own page. A modal card counts toward the global overlay stack; the floating window
    // covers nothing in the app, so it does not.
    <Dialog
      open
      modal={!isFloating}
      title='Incoming call'
      size='sm'
      mobileVariant='dialog'
      // A ringing call is answered or declined deliberately. Dismissing the card by pressing
      // Escape or clicking away used to hang up on the caller, which is far too easy to do by accident.
      dismissible={false}
      {...(container !== undefined && { container })}
      // The call overlay colour stays the card's own token; the package supplies the fade. The
      // floating window has no backdrop at all.
      {...(!isFloating && { backdropClassName: 'bg-(--call-modal-overlay)' })}
      testId='incoming-call-modal'
      // Focus goes to Decline on open, docked or floating, as the Radix dialog did.
      focusRef={declineRef}
      className={cn(
        'incoming-call-card flex flex-col rounded-[18px]',
        // Fixed height so back-to-back calls never resize the card (the package caps it to the viewport).
        'min-h-[520px] px-7 pb-6 pt-[26px]',
        'ring-border text-popover-foreground',
        'shadow-(--call-modal-shadow) outline-hidden focus:outline-hidden',
      )}
    >
      {/* Absolute so it never competes with the centred context line for
          width, and so showing it cannot change the card's fixed height. */}
      {vm.isSilenced && (
        // Native tooltip on a wrapper rather than the shared Tooltip:
        // nothing else on this card is hoverable, and the label is a
        // nicety, not the reason the user is looking at it. (lucide icons
        // take no `title`, hence the span.)
        <span
          aria-label='Ringing silently'
          title='Ringing silently'
          className='absolute right-5 top-5 text-muted-foreground'
        >
          <BellOff className='h-3.5 w-3.5' />
        </span>
      )}

      <IncomingCallContextLine context={vm.context} />

      {/* Takes the slack, so states with a shorter context line or no
              subtitle redistribute as whitespace instead of leaving a hole. */}
      <div className='flex flex-1 flex-col items-center justify-center py-5'>
        <IncomingCallIdentity identity={vm.identity} />

        <div className='mt-4 text-center text-lg font-semibold tracking-[-0.2px] text-foreground'>
          {vm.name}
        </div>

        {vm.subtitle && (
          <div className='mt-[5px] line-clamp-2 max-h-10 max-w-[340px] text-center text-sm leading-[1.4] text-muted-foreground text-pretty'>
            {vm.subtitle}
          </div>
        )}

        {media?.cameraOn && media.previewStream && (
          <IncomingCallCameraPreview stream={media.previewStream} />
        )}
      </div>

      {vm.isInActiveCall && (
        <div className='mb-4 flex items-start gap-2 rounded-[9px] bg-muted px-3 py-[9px] ring-1 ring-border'>
          <AlertTriangle className='mt-px h-3.5 w-3.5 shrink-0 text-(--call-notice-icon)' />
          <span className='text-[12.5px] leading-[1.45] text-muted-foreground'>
            Accepting will end your current call
          </span>
        </div>
      )}

      {media && <IncomingCallMediaToggles callId={vm.callId} {...media} />}

      <IncomingCallActions
        declineRef={declineRef}
        callId={vm.callId}
        isInActiveCall={vm.isInActiveCall}
        onAccept={onAccept}
        onReject={onReject}
      />
    </Dialog>
  );
}
