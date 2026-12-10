import { ReactElement, useSyncExternalStore } from 'react';
import { ExternalLink } from 'lucide-react';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { openLink } from '@/utils/openLink';
import {
  cancelClawDesktopLink,
  clawLinkDeviceUrl,
  formatLinkCode,
  getClawDesktopLinkState,
  restartClawDesktopLink,
  subscribeClawDesktopLink,
  type ClawDesktopLinkState,
} from '@/services/claw/clawDesktopLink';

export const useClawDesktopLinkState = (): ClawDesktopLinkState =>
  useSyncExternalStore(subscribeClawDesktopLink, getClawDesktopLinkState);

/** The code, the "Open browser" button and the wait, for one non-idle link state. */
function LinkContent({
  state,
}: {
  state: Exclude<ClawDesktopLinkState, { step: 'idle' }>;
}): ReactElement {
  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h2 className='text-base font-semibold'>Approve this desktop app from your browser</h2>
        <p className='mt-1 text-sm text-muted-foreground'>
          Open your browser, type this code and approve with your passkey.
        </p>
      </div>

      {state.step === 'starting' && (
        <p className='py-6 text-center text-sm text-muted-foreground'>Getting a code…</p>
      )}

      {state.step === 'waiting' && (
        <>
          <div className='rounded-lg border border-border p-4 text-center'>
            <p
              className='font-mono text-3xl font-semibold tracking-widest select-all'
              data-testid='claw-desktop-link-code'
            >
              {formatLinkCode(state.code)}
            </p>
            <p className='mt-2 text-xs text-muted-foreground'>{state.label}</p>
          </div>
          <p className='text-xs text-muted-foreground'>
            Waiting for your browser… The code works for 10 minutes.
          </p>
        </>
      )}

      {state.step === 'expired' && (
        <p className='text-sm text-muted-foreground'>This code has expired. Get a new one.</p>
      )}
      {state.step === 'failed' && (
        <p className='text-sm text-muted-foreground'>
          Couldn&apos;t start the approval. Try again.
        </p>
      )}

      <div className='flex justify-end gap-2'>
        <Button variant='outline' onClick={cancelClawDesktopLink}>
          Cancel
        </Button>
        {state.step === 'waiting' && (
          <Button
            onClick={() =>
              openLink(clawLinkDeviceUrl(state.requestId), null, { force: 'external' })
            }
            data-track-category='ask-ai'
            data-track-name='CLAW_DESKTOP_LINK_OPEN_BROWSER'
          >
            <ExternalLink className='size-3.5' />
            Open browser
          </Button>
        )}
        {(state.step === 'expired' || state.step === 'failed') && (
          <Button onClick={restartClawDesktopLink}>Get a new code</Button>
        )}
      </div>
    </div>
  );
}

/**
 * The desktop app's "approve me from your browser" dialog (services/claw/clawDesktopLink.ts):
 * the code to type, a button that opens the approving page in the system browser, and a wait
 * until the browser has approved. Shows only while a link runs. Mounted once per window: as a
 * dialog at the app root, and `inline` inside the Claw overlay window, which is click-through
 * outside its panel, so it covers the panel instead of opening a page-wide dialog.
 */
export function ClawDesktopLinkHost({ inline = false }: { inline?: boolean }): ReactElement | null {
  const state = useClawDesktopLinkState();
  if (state.step === 'idle') return null;

  if (inline) {
    return (
      <div
        role='dialog'
        aria-modal='true'
        aria-label='Approve this desktop app from your browser'
        className='absolute inset-0 z-40 flex flex-col justify-center overflow-auto bg-popover p-5 text-popover-foreground'
      >
        <LinkContent state={state} />
      </div>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) cancelClawDesktopLink();
      }}
      title='Approve this desktop app from your browser'
      description='Type the code below in your browser, then approve with your passkey.'
      mobileVariant='dialog'
      className='p-6'
    >
      <LinkContent state={state} />
    </Dialog>
  );
}
