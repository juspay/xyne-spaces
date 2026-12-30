import { useEffect, useRef, type ReactElement } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import type { AuditedCallSummary } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { CALL_AUDIT_TRACK, PAGE_COLUMN, ROOM_FOR_PHONE_NAV } from './callAudit.utils';
import { CheckedCall } from './CheckedCall';
import type { useOpenCall } from './useOpenCall';

interface AuditedCallPageProps {
  auditId: string;
  call: AuditedCallSummary;
  /** The calls it is one of, as they are listed. */
  listed: AuditedCallSummary[];
  openCall: ReturnType<typeof useOpenCall>;
}

/** One call in place of the audit, with the ways back to all calls and on to the next. */
export const AuditedCallPage = ({
  auditId,
  call,
  listed,
  openCall,
}: AuditedCallPageProps): ReactElement => {
  const contentRef = useRef<HTMLDivElement>(null);
  const canOpen = listed.filter(one => one.call ?? one.recording);
  const at = canOpen.findIndex(({ id }) => id === call.id);

  // It covers the list, and takes the focus from it. The keys that scroll then scroll the call.
  useEffect(() => contentRef.current?.focus(), []);

  const renderStep = (step: 'Previous' | 'Next', icon: ReactElement, to?: string): ReactElement => (
    <Button
      type='button'
      variant='ghost'
      size='iconSm'
      className='text-muted-foreground aria-disabled:cursor-default aria-disabled:opacity-40'
      // Not `disabled`: at the last call the keyboard's focus would be lost.
      aria-disabled={!to}
      onClick={() => to && openCall.open(to)}
      aria-label={`${step} call`}
      title={`${step} call`}
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name={`${step}_Call`}
    >
      {icon}
    </Button>
  );

  return (
    <div className='absolute inset-0 z-20 flex flex-col bg-background'>
      <div className={cn(PAGE_COLUMN, 'flex-row items-center justify-between py-3')}>
        <Button
          type='button'
          variant='ghost'
          size='sm'
          className='-ml-2.5 text-muted-foreground'
          onClick={openCall.close}
          data-track-category={CALL_AUDIT_TRACK}
          data-track-name='Close_Audited_Call'
        >
          <ArrowLeft aria-hidden />
          All calls
        </Button>
        {at >= 0 && canOpen.length > 1 && (
          <div className='-mr-2 flex items-center gap-1'>
            <span className='mr-1 text-sm tabular-nums text-muted-foreground' aria-live='polite'>
              {at + 1} of {canOpen.length}
            </span>
            {renderStep('Previous', <ChevronLeft aria-hidden />, canOpen[at - 1]?.id)}
            {renderStep('Next', <ChevronRight aria-hidden />, canOpen[at + 1]?.id)}
          </div>
        )}
      </div>
      <div
        // Each call starts at its top.
        key={call.id}
        ref={contentRef}
        tabIndex={-1}
        className={cn('min-h-0 flex-1 overflow-y-auto outline-hidden', ROOM_FOR_PHONE_NAV)}
      >
        <div className={cn(PAGE_COLUMN, 'pb-6')}>
          <CheckedCall auditId={auditId} call={call} />
        </div>
      </div>
    </div>
  );
};
