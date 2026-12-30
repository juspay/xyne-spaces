import type { ReactElement } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight } from '@xyne/icons';
import { Button, buttonVariants } from '@/components/ui/Button';
import { FieldLabel } from '@/components/ui/Field/Field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { usePollWhenShown } from '@/hooks/usePageCoverage';
import { usePlatform } from '@/hooks/usePlatform';
import { useUsersById } from '@/hooks/useUsers';
import {
  CALL_AUDIT_QUERY_KEYS,
  listAudits,
  type Audit,
  type AuditDesk,
} from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { getUserDisplayName } from '@/utils/userDisplayName';
import { auditFindings, auditResultPath, whenText } from './auditResults.utils';
import { CALL_AUDIT_TRACK, POLL_MS, pluralize, ROOM_FOR_PHONE_NAV } from './callAudit.utils';
import { CallAuditHeader } from './CallAuditHeader';
import { FindingText } from './FindingText';
import { LoadError } from './LoadError';

const AuditRow = ({ audit, runBy }: { audit: Audit; runBy: string }): ReactElement => (
  <li className='transition-colors'>
    <Link
      to={auditResultPath(audit.id)}
      className='grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 px-4 py-3 text-sm text-muted-foreground md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_170px_auto]'
      data-track-category={CALL_AUDIT_TRACK}
      data-track-name='Open_Audit'
    >
      <span className='flex min-w-0 flex-col gap-0.5'>
        <span className='truncate font-medium text-foreground'>
          {audit.ruleBookNames.join(', ')}
        </span>
        <span>{pluralize(audit.callCount, 'call')}</span>
      </span>
      <span className='flex flex-col gap-0.5 max-md:order-last max-md:col-span-2'>
        {auditFindings(audit).map(finding => (
          <FindingText key={finding.tone} finding={finding} />
        ))}
      </span>
      <span className='flex flex-col gap-0.5 max-md:order-last max-md:col-span-2'>
        <span className='tabular-nums'>{whenText(audit.createdAt)}</span>
        <span className='truncate'>by {runBy}</span>
      </span>
      <ChevronRight className='size-4 shrink-0 self-center' aria-hidden />
    </Link>
  </li>
);

/** The choice beside the desks: the audits of the user's own uploads. In the URL it is `source`, as in the form. */
const UPLOADS = 'uploads';

/** The audits that were run on a desk, or on the user's uploads, newest first. */
export default function DeskAudits(): ReactElement {
  const desks = useOutletContext<AuditDesk[]>();
  const [params, setParams] = useSearchParams();
  const { isMobile } = usePlatform();
  const usersById = useUsersById();

  const ofUploads = params.get('source') === UPLOADS;
  const desk = desks.find(({ id }) => id === params.get('desk')) ?? desks[0];
  const deskId = ofUploads ? null : (desk?.id ?? '');
  const queryKey = CALL_AUDIT_QUERY_KEYS.audits(deskId);
  const isShown = usePollWhenShown(queryKey);
  const { data, isLoadingError, isRefetchError, refetch, ...pages } = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => listAudits(deskId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: page => page.nextCursor,
    enabled: deskId !== '',
    staleTime: 0,
    refetchInterval: ({ state }) => {
      const isRunning = state.data?.pages.some(({ audits }) =>
        audits.some(({ status }) => status === 'running'),
      );
      return isRunning && isShown() ? POLL_MS : false;
    },
  });

  const audits = data?.pages.flatMap(page => page.audits) ?? [];

  const pick = (id: string): void =>
    setParams(
      previous => {
        const next = new URLSearchParams(previous);
        if (id === UPLOADS) {
          next.set('source', UPLOADS);
          return next;
        }
        next.delete('source');
        next.set('desk', id);
        // The form's agents are those of the desk it had.
        if (id !== desk?.id) next.delete('agents');
        return next;
      },
      { replace: true },
    );

  const renderAudits = (): ReactElement => {
    if (audits.length > 0) {
      return (
        <>
          <ul
            className={cn(
              'divide-y divide-border overflow-hidden rounded-lg border border-border',
              !isMobile && '*:hover:bg-accent/50',
            )}
          >
            {audits.map(audit => (
              <AuditRow
                key={audit.id}
                audit={audit}
                runBy={getUserDisplayName(usersById.get(audit.requestedBy))}
              />
            ))}
          </ul>
          {pages.hasNextPage && (
            <Button
              type='button'
              variant='outline'
              size='sm'
              className='self-center'
              loading={pages.isFetchingNextPage}
              onClick={() => void pages.fetchNextPage()}
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Show_Older_Audits'
            >
              Show older audits
            </Button>
          )}
        </>
      );
    }
    if (data) {
      return (
        <div className='flex flex-col items-center gap-4 rounded-lg border border-dashed border-border px-4 py-12 text-center'>
          <div className='flex flex-col gap-1 text-sm text-muted-foreground'>
            <p className='font-medium text-foreground'>No audits yet</p>
            <p>
              Audits {ofUploads ? 'of recordings you upload' : `that are run on ${desk?.name}`} show
              here with their results.
            </p>
          </div>
          <Link
            to={
              deskId === null
                ? `/call-audit?source=${UPLOADS}`
                : `/call-audit?desk=${encodeURIComponent(deskId)}`
            }
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Start_First_Audit'
          >
            Run an audit
          </Link>
        </div>
      );
    }
    if (isLoadingError) {
      return (
        <div className='rounded-lg border border-dashed border-border px-4 py-12 text-center'>
          <LoadError what='audits' onRetry={() => void refetch()} />
        </div>
      );
    }
    return (
      <div className='flex flex-col gap-2' role='status' aria-label='Loading audits'>
        <Skeleton className='h-20 w-full' />
        <Skeleton className='h-20 w-full' />
        <Skeleton className='h-20 w-full' />
      </div>
    );
  };

  return (
    <div className='min-h-0 flex-1 overflow-y-auto'>
      <div
        className={cn(
          'mx-auto flex w-full max-w-[800px] flex-col gap-5 px-4 pb-6 pt-5 md:px-6',
          ROOM_FOR_PHONE_NAV,
        )}
      >
        <CallAuditHeader active='results' />
        <div className='flex min-w-0 items-center gap-2.5'>
          <FieldLabel htmlFor='call-audit-results-desk' className='shrink-0'>
            Audits of
          </FieldLabel>
          <Select value={deskId ?? UPLOADS} onValueChange={pick}>
            <SelectTrigger
              id='call-audit-results-desk'
              className='w-64 min-w-0 max-md:grow [&>span]:truncate'
              data-track-category={CALL_AUDIT_TRACK}
              data-track-name='Open_Result_Desks'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {desks.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
              <SelectSeparator />
              <SelectItem value={UPLOADS}>Uploaded recordings</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {isRefetchError && audits.length > 0 && (
          <LoadError what='latest results' onRetry={() => void refetch()} />
        )}
        {renderAudits()}
      </div>
    </div>
  );
}
