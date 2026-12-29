import type { ReactElement } from 'react';
import { LockClose } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { useClawBrowserApproved, useClawDevices } from '@/hooks/useClawDevices';
import { ClawDeviceApproval } from './ClawDeviceApproval';
import { THIS } from './ClawDeviceApproval.utils';

/** The chat's texts open as it loads. */
function reloadPage(): Promise<void> {
  window.location.reload();
  return Promise.resolve();
}

/** In place of a chat's locked turns (lockedTurnView): it is encrypted, and how to open it. */
export function LockedTurns({ view }: { view: 'card' | 'line' | 'hidden' }): ReactElement | null {
  if (view === 'hidden') return null;
  if (view === 'card') return <LockedChatCard />;
  return (
    <p className='flex items-center justify-center gap-1.5 py-4 text-xs text-muted-foreground'>
      <LockClose className='size-3.5 shrink-0' aria-hidden />
      Encrypted messages
    </p>
  );
}

function LockedChatCard(): ReactElement {
  const approved = useClawBrowserApproved();
  const { data } = useClawDevices();
  const firstPasskey = data?.passkeys.length === 0;
  return (
    <section
      aria-label='Encrypted chat'
      className='mx-auto my-8 flex w-full max-w-sm flex-col items-center rounded-xl border border-border bg-card px-6 py-8 text-center'
    >
      <div className='flex size-11 items-center justify-center rounded-full bg-muted text-foreground'>
        <LockClose className='size-5' aria-hidden />
      </div>
      <h2 className='mt-4 text-base font-semibold text-foreground'>This chat is encrypted</h2>
      <p className='mt-1.5 text-sm text-muted-foreground'>
        {approved
          ? "We couldn't open it just now. Reload to try again."
          : firstPasskey
            ? 'Add your passkey to read it.'
            : `Use your passkey to read it in this ${THIS}.`}
      </p>
      {approved ? (
        <Button
          size='default'
          className='mt-5'
          onClick={() => void reloadPage()}
          data-track-category='ask-ai'
          data-track-name='CLAW_LOCKED_CHAT_RELOAD'
        >
          Reload
        </Button>
      ) : (
        <ClawDeviceApproval
          label={firstPasskey ? 'Add passkey' : 'Unlock with passkey'}
          onApproved={reloadPage}
          className='mt-5 items-center'
        />
      )}
    </section>
  );
}
