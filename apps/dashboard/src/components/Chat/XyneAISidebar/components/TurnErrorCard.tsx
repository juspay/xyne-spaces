import type { ReactElement } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Message } from '../utils/XyneAITypes';
import { cn } from '../../../../utils/classNames';
import { ClawDeviceApproval } from '../../../ClawDeviceApproval/ClawDeviceApproval';
import { resumeContinuation } from '../../../../services/claw/clawAgentApproval';

/**
 * Why an assistant turn failed: title, code, message, help text and the raw
 * backend error behind a disclosure. Shared by the Ask AI sidebar and the
 * AI screen so a failed reply never ends silently after its steps. When the
 * browser isn't approved for Claw, it offers approving it and sending again
 * (`onApproveAndResend`); on a turn from history, approving it and reloading,
 * which opens the chat's sealed text.
 */
/** Approved from a turn in history: reload, which opens the chat's sealed text. */
function reloadChat(): Promise<void> {
  window.location.reload();
  return Promise.resolve();
}

export function TurnErrorCard({
  errorInfo,
  className,
  onApproveAndResend,
  continuation,
}: {
  errorInfo: NonNullable<Message['errorInfo']>;
  className?: string;
  onApproveAndResend?: (() => Promise<void>) | undefined;
  /** The row a parked continuation can be resumed onto (CONTINUATION_RESUMABLE). */
  continuation?: { assistantMessageId: string; conversationId: string } | undefined;
}): ReactElement {
  return (
    <div
      role='alert'
      className={cn('border border-destructive/20 bg-destructive/5 p-3', className)}
    >
      <div className='flex items-start gap-2'>
        <AlertTriangle size={14} className='mt-0.5 shrink-0 text-destructive' />
        <div className='flex-1 min-w-0'>
          <div className='text-xs font-medium text-destructive'>
            {errorInfo.title}
            {errorInfo.code && (
              <span className='ml-1 text-[10px] opacity-70'>({errorInfo.code})</span>
            )}
          </div>
          <div className='mt-0.5 text-xs text-muted-foreground'>{errorInfo.message}</div>
          {errorInfo.helpText && (
            <div className='mt-1 text-[11px] text-muted-foreground/80'>{errorInfo.helpText}</div>
          )}
          {errorInfo.code === 'CONTINUATION_RESUMABLE' && continuation ? (
            // Approving first covers the browser that never was approved; an approved one
            // skips straight through. Either way the signature is made inside the click.
            <ClawDeviceApproval
              label='Continue'
              doneText='Continuing…'
              onApproved={() =>
                resumeContinuation(continuation.assistantMessageId, continuation.conversationId)
              }
            />
          ) : errorInfo.code === 'CLAW_DEVICE_REQUIRED' && onApproveAndResend ? (
            <ClawDeviceApproval onApproved={onApproveAndResend} />
          ) : errorInfo.code === 'CLAW_DEVICE_REQUIRED' ||
            errorInfo.code === 'CLAW_HISTORY_LOCKED' ? (
            <ClawDeviceApproval label='Approve this browser' onApproved={reloadChat} />
          ) : null}
          {errorInfo.rawError && (
            <details className='mt-2'>
              <summary className='text-[10px] text-muted-foreground/60 cursor-pointer hover:text-muted-foreground'>
                Technical details
              </summary>
              <pre className='mt-1 max-h-32 overflow-y-auto rounded bg-muted p-2 text-[10px] text-muted-foreground whitespace-pre-wrap break-all'>
                {errorInfo.rawError}
              </pre>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
