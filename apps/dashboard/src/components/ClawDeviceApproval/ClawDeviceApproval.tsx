import { ReactElement, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { approveClawDevice } from '@/services/claw/clawDevice';
import { useAuthContext } from '@/providers/AuthProvider';
import { isElectronApp } from '@/utils/electronApp';
import type { ClawDeviceApprovalProps, ClawDeviceApprovalStatus } from './ClawDeviceApproval.types';
import { FAILURE_TEXT } from './ClawDeviceApproval.utils';

/**
 * Inside a turn that failed because this browser isn't approved for Claw: approve it with the
 * passkey right here (the click is what lets the browser show the prompt), then send the message
 * again. In the desktop app the approval happens in the system browser (the link dialog). Tells
 * the user why when it can't.
 */
export function ClawDeviceApproval({
  onApproved,
  label,
  doneText,
  className,
}: ClawDeviceApprovalProps): ReactElement {
  const { user } = useAuthContext();
  const [status, setStatus] = useState<ClawDeviceApprovalStatus>('idle');
  const failure = status in FAILURE_TEXT ? FAILURE_TEXT[status as keyof typeof FAILURE_TEXT] : null;
  const busy = status === 'approving' || status === 'sending';
  const desktop = isElectronApp();

  const approve = async (): Promise<void> => {
    setStatus('approving');
    const failed = await approveClawDevice({ email: user?.email, name: user?.name });
    if (failed) {
      setStatus(failed);
      return;
    }
    setStatus('sending');
    try {
      await onApproved();
      if (doneText) setStatus('sent');
    } catch {
      setStatus('failed');
    }
  };

  if (status === 'sent' && doneText) {
    return <p className={cn('mt-2 text-xs text-muted-foreground', className)}>{doneText}</p>;
  }

  return (
    <div className={cn('mt-2 flex flex-col gap-2', className)}>
      {failure && <p className='text-xs text-muted-foreground'>{failure.text}</p>}
      {(!failure || failure.canRetry) && (
        <div>
          <Button
            size='sm'
            disabled={busy}
            onClick={() => void approve()}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_BROWSER'
          >
            <KeyRound className='size-3.5' />
            {status === 'approving'
              ? desktop
                ? 'Waiting for your browser…'
                : 'Waiting for your passkey…'
              : status === 'sending'
                ? 'Sending…'
                : (label ??
                  (desktop
                    ? 'Approve this desktop app and send'
                    : 'Approve this browser and send'))}
          </Button>
        </div>
      )}
    </div>
  );
}
