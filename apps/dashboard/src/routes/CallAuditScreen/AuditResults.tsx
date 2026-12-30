import type { ReactElement, ReactNode } from 'react';
import { useOutletContext, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/Skeleton';
import { usePollWhenShown } from '@/hooks/usePageCoverage';
import { usePermissions } from '@/hooks/usePermissions';
import { useUsersById } from '@/hooks/useUsers';
import { CALL_AUDIT_QUERY_KEYS, getAudit, type AuditDesk } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { getUserDisplayName } from '@/utils/userDisplayName';
import { AuditedCalls } from './AuditedCalls';
import { AuditHeading, BackToResults } from './AuditHeading';
import { failedWith, PAGE_COLUMN, POLL_MS, ROOM_FOR_PHONE_NAV } from './callAudit.utils';
import { CheckedCall } from './CheckedCall';
import { LoadError } from './LoadError';

/** An audit without calls to show: what there is to say instead. */
const Message = ({
  heading,
  title,
  children,
}: {
  heading: ReactNode;
  title?: string;
  children: ReactNode;
}): ReactElement => (
  <div className={cn(PAGE_COLUMN, 'gap-5 pt-3')}>
    {heading}
    <div className='flex flex-col items-center gap-1 rounded-lg border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground'>
      {title && <p className='font-medium text-foreground'>{title}</p>}
      {children}
    </div>
  </div>
);

/** One audit: how far it is, its calls, and what was found in each. */
export default function AuditResults(): ReactElement {
  const desks = useOutletContext<AuditDesk[]>();
  const { runId = '' } = useParams();
  const usersById = useUsersById();
  const canSeeWorkflows = usePermissions().some(({ resourceName }) => resourceName === 'WORKFLOWS');
  const queryKey = CALL_AUDIT_QUERY_KEYS.audit(runId);
  const isShown = usePollWhenShown(queryKey);
  const { data, error, isRefetchError, refetch } = useQuery({
    queryKey,
    queryFn: () => getAudit(runId),
    staleTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.audit.status === 'running' && isShown() ? POLL_MS : false,
  });

  if (!data) {
    if (!error) {
      return (
        <div className={cn(PAGE_COLUMN, 'gap-5 pt-13')} role='status' aria-label='Loading audit'>
          <Skeleton className='h-12 w-64 max-w-full' />
          <Skeleton className='h-18 w-full rounded-lg' />
          <Skeleton className='h-48 w-full rounded-lg' />
          <Skeleton className='h-64 w-full rounded-lg' />
        </div>
      );
    }
    if (failedWith(error, 404)) {
      return (
        <Message heading={<BackToResults />} title='There is no such audit'>
          <p>Check the link, or pick the audit from the results.</p>
        </Message>
      );
    }
    if (failedWith(error, 403)) {
      return (
        <Message heading={<BackToResults />} title="You can't see this audit">
          <p>
            Audits of desk calls are for the desk&apos;s owner and admins, and audits of uploaded
            recordings for the person who ran them.
          </p>
        </Message>
      );
    }
    return (
      <Message heading={<BackToResults />}>
        <LoadError what='audit' onRetry={() => void refetch()} />
      </Message>
    );
  }

  const { audit, calls } = data;
  const heading = (
    <>
      <AuditHeading
        audit={audit}
        auditOf={
          audit.deskId === null
            ? 'Uploaded recordings'
            : desks.find(({ id }) => id === audit.deskId)?.name
        }
        runBy={getUserDisplayName(usersById.get(audit.requestedBy))}
        canSeeRun={canSeeWorkflows}
      />
      {isRefetchError && <LoadError what='latest results' onRetry={() => void refetch()} />}
    </>
  );

  const [first] = calls;
  // With a single call there is nothing to sum up, or to pick from.
  if (calls.length === 1 && (first?.call ?? first?.recording)) {
    return (
      <div className={cn('min-h-0 flex-1 overflow-y-auto', ROOM_FOR_PHONE_NAV)}>
        <div className={cn(PAGE_COLUMN, 'gap-5 pb-6 pt-3')}>
          {heading}
          <CheckedCall auditId={audit.id} call={first} />
        </div>
      </div>
    );
  }
  if (calls.length > 0) return <AuditedCalls audit={audit} calls={calls} heading={heading} />;
  if (audit.status === 'failed') {
    return (
      <Message heading={heading} title='The workflow stopped before it checked a call'>
        <p>
          {canSeeWorkflows
            ? 'Its run says why.'
            : 'Ask whoever looks after the workflow to look at its run.'}
        </p>
      </Message>
    );
  }
  return (
    <Message heading={heading}>
      <p>The calls show here by themselves in a moment.</p>
    </Message>
  );
}
