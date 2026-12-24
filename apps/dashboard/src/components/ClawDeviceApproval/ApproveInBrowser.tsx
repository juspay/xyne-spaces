import { ReactElement, useEffect, useRef, useState } from 'react';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { startDesktopApproval, type DesktopApproval } from '@/services/claw/clawDevice';
import { useCopyButton } from '@/hooks/useCopyButton';
import type { ClawDeviceApprovalProps } from './ClawDeviceApproval.types';

type Step = 'idle' | 'busy' | 'waiting' | 'sent' | 'timed-out' | 'failed' | 'unfinished';

const STOPPED: Partial<Record<Step, string>> = {
  'timed-out': "The app wasn't approved in time. Try again to get a new code.",
  failed: "Couldn't approve this app. Try again.",
  unfinished: "This app is approved, but the last step didn't finish. Try again.",
};

/**
 * Approve the desktop app, which can't use passkeys, in the user's browser: opens the approval
 * page there and shows the code to type on it, then waits until the app is approved.
 */
export function ApproveInBrowser({
  onApproved,
  label,
  doneText,
  className,
}: ClawDeviceApprovalProps): ReactElement {
  const [step, setStep] = useState<Step>('idle');
  const [approval, setApproval] = useState<DesktopApproval | null>(null);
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
    } catch {
      setStep('unfinished');
    }
  };

  const cancel = (): void => {
    waiting.current?.abort();
    setStep('idle');
  };

  if (step === 'sent') {
    return <p className={cn('mt-2 text-xs text-muted-foreground', className)}>{doneText}</p>;
  }

  if (step === 'waiting' && approval) {
    return (
      <div className={cn('mt-2 flex flex-col gap-2 text-xs text-muted-foreground', className)}>
        <p>Type this code on the page that opened in your browser, then use your passkey.</p>
        <p className='select-text font-mono text-xl font-semibold tracking-widest text-foreground'>
          {`${approval.code.slice(0, 4)}-${approval.code.slice(4)}`}
        </p>
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            size='sm'
            variant='outline'
            onClick={() => openPage(approval.link)}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_APP_OPEN_PAGE'
          >
            Open the page again
          </Button>
          <Button
            size='sm'
            variant='ghost'
            onClick={() => copy(approval.link)}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_APP_COPY_LINK'
          >
            {copied ? 'Copied' : 'Copy link'}
          </Button>
          <Button
            size='sm'
            variant='ghost'
            onClick={cancel}
            data-track-category='ask-ai'
            data-track-name='CLAW_APPROVE_APP_CANCEL'
          >
            Cancel
          </Button>
        </div>
        <p>Your passkey is in another browser? Copy the link and open it there.</p>
      </div>
    );
  }

  return (
    <div className={cn('mt-2 flex flex-col gap-2', className)}>
      {STOPPED[step] && <p className='text-xs text-muted-foreground'>{STOPPED[step]}</p>}
      <div>
        <Button
          size='sm'
          disabled={step === 'busy'}
          onClick={() => void start()}
          data-track-category='ask-ai'
          data-track-name='CLAW_APPROVE_APP'
        >
          {step === 'busy' ? 'One moment…' : label}
        </Button>
      </div>
    </div>
  );
}
