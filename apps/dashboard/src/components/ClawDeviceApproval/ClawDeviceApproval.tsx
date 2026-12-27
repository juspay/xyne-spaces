import { ReactElement, ReactNode, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { LockClose, MultipleCrossCancelDefault } from '@xyne/icons';
import { cn } from '@/utils/classNames';
import { Button } from '@/components/ui/Button';
import { Link } from '@/components/ui/WorkspaceLink';
import { useClawBrowserApproved } from '@/hooks/useClawDevices';
import { approveClawDevice, isDesktopApp } from '@/services/claw/clawDevice';
import { useAuthContext } from '@/providers/AuthProvider';
import { hasPasskeys } from '../../../../../packages/xyne-claw-shared/browser/device';
import { hasAnyMarker } from '../../../../../packages/xyne-claw-shared/src/text-refs';
import type { ClawDeviceApprovalProps, ClawDeviceApprovalStatus } from './ClawDeviceApproval.types';
import { afterApprovalText, FAILURE_TEXT, THIS } from './ClawDeviceApproval.utils';
import { ApproveInBrowser } from './ApproveInBrowser';

/**
 * Inside a turn that failed because this browser isn't approved for Claw: approve it with the
 * passkey right here (the click is what lets the browser show the prompt), then send the message
 * again. Tells the user why when it can't. The desktop app is approved in the user's browser.
 */
export function ClawDeviceApproval({
  label = `Approve this ${THIS} and send`,
  ...props
}: ClawDeviceApprovalProps): ReactElement {
  const Approval = isDesktopApp() ? ApproveInBrowser : ApproveHere;
  return <Approval {...props} label={label} />;
}

function ApproveHere({
  onApproved,
  label,
  doneText,
  className,
}: ClawDeviceApprovalProps): ReactElement {
  const { user } = useAuthContext();
  const [status, setStatus] = useState<ClawDeviceApprovalStatus>('idle');
  const [unfinished, setUnfinished] = useState<string | null>(null);
  const failure = unfinished
    ? { text: unfinished, canRetry: true }
    : status in FAILURE_TEXT
      ? FAILURE_TEXT[status as keyof typeof FAILURE_TEXT]
      : null;
  const busy = status === 'approving' || status === 'sending';

  const approve = async (): Promise<void> => {
    setUnfinished(null);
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
    } catch (err) {
      setUnfinished(afterApprovalText(err));
      setStatus('idle');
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
              ? 'Waiting for your passkey…'
              : status === 'sending'
                ? 'Sending…'
                : label}
          </Button>
        </div>
      )}
    </div>
  );
}

const canApprove = (): boolean => isDesktopApp() || hasPasskeys();

/** Approved from a sealed text or the banner: reload, since texts open as the screen loads them. */
function reloadPage(): Promise<void> {
  window.location.reload();
  return Promise.resolve();
}

function SealedNote({ className }: { className?: string | undefined }): ReactElement {
  const approved = useClawBrowserApproved();
  const offered = canApprove();
  return (
    <div className={cn('flex flex-col gap-1 text-xs text-muted-foreground', className)}>
      <p className='flex items-center gap-1.5'>
        <LockClose className='size-3.5 shrink-0' aria-hidden />
        {approved
          ? `Sealed. This ${THIS} can't open it.`
          : offered
            ? `Sealed. Approve this ${THIS} to view.`
            : `Sealed. ${FAILURE_TEXT['passkeys-unsupported'].text}`}
      </p>
      {approved === false && offered && (
        <div className='flex flex-wrap items-center gap-3'>
          <ClawDeviceApproval
            label={`Approve this ${THIS}`}
            onApproved={reloadPage}
            className='mt-0'
          />
          <Link to='/ai/settings' className='text-foreground underline underline-offset-2'>
            Devices
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * `children`, or in their place, while `value` still holds a sealed text this browser couldn't
 * open, a note that says so (with approving this browser, when it isn't approved yet).
 */
export function ClawSealedText({
  value,
  children,
  className,
}: {
  value: unknown;
  children?: ReactNode;
  className?: string | undefined;
}): ReactElement {
  return hasAnyMarker(value) ? <SealedNote className={className} /> : <>{children}</>;
}

const BANNER_DISMISSED_KEY = 'xyne:claw-approve-banner-dismissed';

/** While this browser isn't approved for Claw: why texts stay sealed, and approving it. */
export function ClawApproveBrowserBanner(): ReactElement | null {
  const approved = useClawBrowserApproved();
  const [dismissed, setDismissed] = useState(
    () => sessionStorage.getItem(BANNER_DISMISSED_KEY) === 'true',
  );
  if (approved !== false || dismissed || !canApprove()) return null;
  return (
    // Right padding keeps it clear of AIShell's floating "Workspace" button.
    <div className='flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/40 py-2 pl-4 pr-32 text-xs text-muted-foreground'>
      <LockClose className='size-3.5 shrink-0' aria-hidden />
      <span>
        This {THIS} isn&apos;t approved for Claw, so your agents&apos; texts and chat history stay
        sealed.
      </span>
      <ClawDeviceApproval label={`Approve this ${THIS}`} onApproved={reloadPage} className='mt-0' />
      <button
        type='button'
        aria-label='Dismiss'
        onClick={() => {
          sessionStorage.setItem(BANNER_DISMISSED_KEY, 'true');
          setDismissed(true);
        }}
        data-track-category='ask-ai'
        data-track-name='CLAW_APPROVE_BANNER_DISMISS'
        className='rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'
      >
        <MultipleCrossCancelDefault className='size-3.5' aria-hidden />
      </button>
    </div>
  );
}
