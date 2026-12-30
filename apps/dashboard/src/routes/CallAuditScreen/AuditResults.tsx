import type { ReactElement, ReactNode } from 'react';
import { Link, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from '@xyne/icons';
import { buttonVariants } from '@/components/ui/Button';
import { FilterPills } from '@/components/ui/FilterPills';
import { Skeleton } from '@/components/ui/Skeleton';
import { usePollWhenShown } from '@/hooks/usePageCoverage';
import { usePermissions } from '@/hooks/usePermissions';
import { useUsersById } from '@/hooks/useUsers';
import {
  CALL_AUDIT_QUERY_KEYS,
  getAudit,
  type AuditDesk,
  type AuditResults as Results,
} from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { formatDate, formatTimeAmPm } from '@/utils/dateUtils';
import { getUserDisplayName } from '@/utils/userDisplayName';
import { AuditedCallList } from './AuditedCallList';
import { AuditedCallPane } from './AuditedCallPane';
import {
  auditFindings,
  CALL_FILTERS,
  callFilterOf,
  filterCalls,
  resultsPath,
} from './auditResults.utils';
import { CALL_AUDIT_TRACK, failedWith, POLL_MS, ROOM_FOR_PHONE_NAV } from './callAudit.utils';
import { FindingText } from './FindingText';
import { LoadError } from './LoadError';
import { useOpenCall } from './useOpenCall';

/** Where the calls would be, when there is something to say instead. */
const Message = ({ title, children }: { title: string; children: ReactNode }): ReactElement => (
  <div className='flex flex-col items-center gap-1 px-4 py-16 text-center text-sm text-muted-foreground'>
    <p className='font-medium text-foreground'>{title}</p>
    {children}
  </div>
);

const BackToResults = ({ deskId }: { deskId?: string | null }): ReactElement => (
  <Link
    to={resultsPath(deskId)}
    aria-label='All results'
    title='All results'
    className={buttonVariants({ variant: 'ghost', size: 'iconSm' })}
    data-track-category={CALL_AUDIT_TRACK}
    data-track-name='Back_To_Results'
  >
    <ArrowLeft aria-hidden />
  </Link>
);

/** The audit's calls beside the one that is open. On a small screen the open call covers them. */
const AuditedCalls = ({ audit, calls }: Results): ReactElement => {
  const [params, setParams] = useSearchParams();
  const openCall = useOpenCall();

  const filter = callFilterOf(params.get('show'));
  const shown = filterCalls(calls, filter);
  // One that is neither a desk call nor an upload has left the desk: there is nothing to open.
  const open = calls.find(
    ({ id, call, recording }) => (call || recording) && id === openCall.openId,
  );

  const setFilter = (key: string): void =>
    setParams(
      previous => {
        const next = new URLSearchParams(previous);
        if (key === 'all') next.delete('show');
        else next.set('show', key);
        return next;
      },
      { replace: true },
    );

  return (
    <div className='flex min-h-0 flex-1 border-t border-border'>
      <div
        className={cn(
          'flex min-h-0 w-full flex-col overflow-y-auto md:w-96 md:shrink-0 md:border-r md:border-border',
          ROOM_FOR_PHONE_NAV,
          open && 'max-md:invisible',
        )}
      >
        <FilterPills
          ariaLabel='Calls to show'
          className='shrink-0 flex-wrap px-4 py-3'
          tabs={CALL_FILTERS.map(({ key, label }) => ({
            value: key,
            label,
            count: filterCalls(calls, key).length,
          }))}
          activeTab={filter}
          onTabChange={setFilter}
        />
        {shown.length > 0 ? (
          <AuditedCallList calls={shown} openCall={openCall} />
        ) : (
          <p className='px-4 py-10 text-center text-sm text-muted-foreground'>
            None of the calls {audit.status === 'running' ? 'so far' : ''}
          </p>
        )}
      </div>
      <div
        className={cn(
          'min-h-0 min-w-0 flex-1 overflow-y-auto bg-background',
          ROOM_FOR_PHONE_NAV,
          open ? 'max-md:absolute max-md:inset-0 max-md:z-20' : 'max-md:hidden',
        )}
      >
        {open ? (
          <AuditedCallPane key={open.id} auditId={audit.id} call={open} onClose={openCall.close} />
        ) : (
          <Message title='Pick a call'>
            <p>Its recording and what was found show here.</p>
          </Message>
        )}
      </div>
    </div>
  );
};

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
    const renderReason = (): ReactElement => {
      if (failedWith(error, 404)) {
        return (
          <Message title='There is no such audit'>
            <p>Check the link, or pick the audit from the results.</p>
          </Message>
        );
      }
      if (failedWith(error, 403)) {
        return (
          <Message title="You can't see this audit">
            <p>
              Audits of desk calls are for the desk&apos;s owner and admins, and audits of uploaded
              recordings for the person who ran them.
            </p>
          </Message>
        );
      }
      if (error) {
        return (
          <div className='py-16 text-center'>
            <LoadError what='audit' onRetry={() => void refetch()} />
          </div>
        );
      }
      return (
        <div className='flex flex-col gap-3 px-4 md:px-6' role='status' aria-label='Loading audit'>
          <Skeleton className='h-6 w-64 max-w-full' />
          <Skeleton className='h-16 w-full md:max-w-96' />
          <Skeleton className='h-16 w-full md:max-w-96' />
          <Skeleton className='h-16 w-full md:max-w-96' />
        </div>
      );
    };
    return (
      <div className='flex flex-col gap-2 pt-4'>
        <div className='px-2 md:px-4'>
          <BackToResults />
        </div>
        {renderReason()}
      </div>
    );
  }

  const { audit, calls } = data;
  const createdAt = new Date(audit.createdAt);
  const auditOf =
    audit.deskId === null
      ? 'Uploaded recordings'
      : desks.find(({ id }) => id === audit.deskId)?.name;
  const runLink = canSeeWorkflows && (
    <Link
      to={`/workflows/runs/${encodeURIComponent(audit.id)}`}
      className={buttonVariants({ variant: 'outline', size: 'sm' })}
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name='View_Run'
    >
      View run
    </Link>
  );

  const renderCalls = (): ReactElement => {
    if (calls.length > 0) return <AuditedCalls audit={audit} calls={calls} />;
    if (audit.status === 'failed') {
      return (
        <Message title='The workflow stopped before it checked a call'>
          <p>
            {canSeeWorkflows
              ? 'Its run says why.'
              : 'Ask whoever looks after the workflow to look at its run.'}
          </p>
        </Message>
      );
    }
    return (
      <Message title='Starting the audit'>
        <p>The calls show here by themselves in a moment.</p>
      </Message>
    );
  };

  return (
    <div className='relative flex min-h-0 flex-1 flex-col'>
      <div className='flex items-start gap-2 px-2 pb-4 pt-4 md:px-4'>
        <BackToResults deskId={audit.deskId} />
        <div className='flex min-w-0 flex-1 flex-col gap-1.5 pr-2'>
          <h1 className='text-xl font-semibold leading-8 tracking-tight text-foreground'>
            {audit.ruleBookNames.join(', ')}
          </h1>
          <p className='text-sm text-muted-foreground'>
            {auditOf && `${auditOf}, `}
            {formatDate(createdAt)}, {formatTimeAmPm(createdAt)}, by{' '}
            {getUserDisplayName(usersById.get(audit.requestedBy))}
          </p>
          <div className='flex flex-wrap gap-x-4 gap-y-1' aria-live='polite'>
            {auditFindings(audit).map(finding => (
              <FindingText key={finding.tone} finding={finding} />
            ))}
          </div>
          {isRefetchError && <LoadError what='latest results' onRetry={() => void refetch()} />}
        </div>
        {runLink}
      </div>
      {renderCalls()}
    </div>
  );
}
