import { useEffect, useRef, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { usePlatform } from '@/hooks/usePlatform';
import type { AuditedCallSummary } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { callFinding } from './auditResults.utils';
import { AuditedCallTitle } from './AuditedCallTitle';
import { CALL_AUDIT_TRACK } from './callAudit.utils';
import { FindingText } from './FindingText';
import type { useOpenCall } from './useOpenCall';

const rowId = (callId: string): string => `audited-call-${callId}`;

interface AuditedCallListProps {
  calls: AuditedCallSummary[];
  openCall: ReturnType<typeof useOpenCall>;
}

/** The calls of an audit, in the order they were picked. */
export const AuditedCallList = ({
  calls,
  openCall: { openId, linkTo },
}: AuditedCallListProps): ReactElement => {
  const { isMobile } = usePlatform();
  const lastOpenId = useRef(openId);

  // Closing a call gives the focus back to its row.
  useEffect(() => {
    if (openId === null && lastOpenId.current) {
      document.getElementById(rowId(lastOpenId.current))?.focus({ preventScroll: true });
    }
    lastOpenId.current = openId;
  }, [openId]);

  return (
    <ul className='divide-y divide-border border-y border-border'>
      {calls.map(call => {
        const content = (
          <>
            <AuditedCallTitle call={call} />
            <FindingText finding={callFinding(call)} className='text-muted-foreground' />
          </>
        );
        return (
          <li key={call.id}>
            {call.call || call.recording ? (
              <Link
                id={rowId(call.id)}
                {...linkTo(call.id)}
                aria-current={call.id === openId || undefined}
                className={cn(
                  'flex flex-col gap-1.5 px-4 py-3 transition-colors aria-[current]:bg-accent',
                  'outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  !isMobile && 'hover:bg-accent/50',
                )}
                data-track-category={CALL_AUDIT_TRACK}
                data-track-name='Open_Audited_Call'
              >
                {content}
              </Link>
            ) : (
              <div className='flex flex-col gap-1.5 px-4 py-3'>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
};
