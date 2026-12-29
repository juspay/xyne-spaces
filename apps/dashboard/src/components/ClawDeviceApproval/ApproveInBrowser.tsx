import { ReactElement, useEffect, useRef, useState } from 'react';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { startDesktopApproval, type DesktopApproval } from '@/services/claw/clawDevice';
import { useCopyButton } from '@/hooks/useCopyButton';
import type { ClawDeviceApprovalProps } from './ClawDeviceApproval.types';
import { afterApproval, type Failure } from './ClawDeviceApproval.utils';

type Step = 'idle' | 'busy' | 'waiting' | 'sent' | 'timed-out' | 'failed';

const STOPPED: Partial<Record<Step, string>> = {
  'timed-out': "The app wasn't approved in time. Try again to get a new code.",
  failed: "Couldn't approve this app. Try again.",
};

/**
 * Approve the desktop app, which can't use passkeys, in the user's browser: opens the approval
 * page there and shows the code to type on it in a dialog, then waits until the app is approved.
 */
export function ApproveInBrowser({
  onApproved,
  label,
  doneText,
  className,
}: ClawDeviceApprovalProps): ReactElement {
  const [step, setStep] = useState<Step>('idle');
  const [approval, setApproval] = useState<DesktopApproval | null>(null);
  const [unfinished, setUnfinished] = useState<Failure | null>(null);
  const { copied, copy } = useCopyButton();
  const waiting = useRef<AbortController | null>(null);

  useEffect(() => (): void => waiting.current?.abort(), []);
  // The approval can take minutes: what to do after it is the latest the card was given.
  const next = useRef(onApproved);
  useEffect(() => {
    next.current = onApproved;
  }, [onApproved]);

  const openPage = (link: string): void => window.electronAPI?.openExternal(link);

  const start = async (): Promise<void> => {
    waiting.current?.abort();
    const { signal } = (waiting.current = new AbortController());
    setUnfinished(null);
    setStep('busy');
    try {
      const pending = await startDesktopApproval();
      if (signal.aborted) return;
      if (pending) {
        setApproval(pending);
        setStep('waiting');
        openPage(pending.link);
        await pending.approved(signal);
        if (signal.aborted) return;
        setStep('busy');
      }
    } catch (err) {
      if (signal.aborted) return;
      const timedOut = (err as { reason?: unknown }).reason === 'approval-timeout';
      setStep(timedOut ? 'timed-out' : 'failed');
      return;
    }
    try {
      await next.current();
      setStep(doneText ? 'sent' : 'idle');
    } catch (err) {
      setUnfinished(afterApproval(err));
      setStep('idle');
    }
  };

  const cancel = (): void => {
    waiting.current?.abort();
    setStep('idle');
  };

  if (step === 'sent') {
    return <p className={cn('mt-2 text-xs text-muted-foreground', className)}>{doneText}</p>;
  }

  const waitingForCode = step === 'waiting' && !!approval;

  return (
    <div className={cn('mt-2 flex flex-col gap-2', className)}>
      {(unfinished?.text ?? STOPPED[step]) && (
        <p className='text-xs text-muted-foreground'>{unfinished?.text ?? STOPPED[step]}</p>
      )}
      {unfinished?.canRetry !== false && (
        <div>
          <Button
            size='default'
            disabled={step === 'busy' || waitingForCode}
            onClick={() => void start()}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_APP'
          >
            {step === 'busy' || waitingForCode ? 'One moment…' : label}
          </Button>
        </div>
      )}
      {approval && (
        <Dialog
          open={waitingForCode}
          onOpenChange={open => !open && cancel()}
          // Clicking back into the app from the browser must not end the wait.
          onPointerDownOutside={event => event.preventDefault()}
          title='Approve this app in your browser'
          description='Type the code on the page that opened, then use your passkey.'
          mobileVariant='dialog'
          className='w-[calc(100vw-2rem)] max-w-sm'
        >
          <div className='flex flex-col gap-4 p-5 text-sm'>
            <div className='flex flex-col gap-1'>
              <h2 className='text-base font-semibold text-foreground'>
                Approve this app in your browser
              </h2>
              <p className='text-muted-foreground'>
                Type this code on the page that opened, then use your passkey.
              </p>
            </div>
            <p className='select-text rounded-md border border-border bg-muted/40 py-3 text-center font-mono text-2xl font-semibold tracking-widest text-foreground'>
              {`${approval.code.slice(0, 4)}-${approval.code.slice(4)}`}
            </p>
            <p className='text-xs text-muted-foreground'>
              Your passkey is in another browser? Copy the link and open it there.
            </p>
            <div className='flex flex-wrap items-center justify-end gap-2'>
              <Button
                size='default'
                variant='ghost'
                className='mr-auto'
                onClick={cancel}
                data-track-category='ask-ai'
                data-track-name='CLAW_APPROVE_APP_CANCEL'
              >
                Cancel
              </Button>
              <Button
                size='default'
                variant='ghost'
                onClick={() => copy(approval.link)}
                data-track-category='ask-ai'
                data-track-name='CLAW_APPROVE_APP_COPY_LINK'
              >
                {copied ? 'Copied' : 'Copy link'}
              </Button>
              <Button
                size='default'
                variant='outline'
                onClick={() => openPage(approval.link)}
                data-track-category='ask-ai'
                data-track-name='CLAW_APPROVE_APP_OPEN_PAGE'
              >
                Open page again
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
