import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '../../components/ui/Button/Button';
import { Dialog } from '../../components/ui/Dialog/Dialog';
import { Table } from '../../components/ui/Table';
import type { ColumnDef } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import Textarea from '../../components/ui/Textarea/Textarea';
import { piiTypeLabel } from '../../components/ui/PiiChip';
import {
  denyDlpAccessRequest,
  dlpErrorCode,
  listDlpAccessRequests,
  type DlpAccessRequest,
  type DlpAccessRequestStatus,
} from '../../services/dlpService';
import {
  entityLabel,
  formatDateTime,
  requestPlacePath,
  requestStatusLabel,
} from './DataProtectionScreen.utils';
import { GiveAccessDialog } from './GiveAccessDialog';
import { useDlpNames } from './useDlpNames';

/** The query key every list of access requests starts with, so one call refreshes them all. */
export const ACCESS_REQUESTS_QUERY_KEY = ['dlp', 'access-requests'] as const;

type StatusFilter = DlpAccessRequestStatus | 'ALL';
const STATUS_TABS = [
  { id: 'PENDING', label: 'Waiting' },
  { id: 'APPROVED', label: 'Approved' },
  { id: 'DENIED', label: 'Denied' },
  { id: 'CANCELLED', label: 'Cancelled' },
  { id: 'ALL', label: 'All' },
] as const;
const NOTE_MAX = 500;

type RequestTableRow = {
  id: string;
  requester: string;
  piiType: string;
  place: string;
  /** The in-app path that opens the place, when there is one. */
  placePath: string | null;
  reason: string;
  requestedAt: string;
  status: string;
  decided: string;
  pending: boolean;
  request: DlpAccessRequest;
};

/** Requests from people who were refused a hidden value, for an admin to approve or deny. */
export function RequestsTab(): ReactElement {
  const names = useDlpNames();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<StatusFilter>('PENDING');
  const [toApprove, setToApprove] = useState<DlpAccessRequest | null>(null);
  const [toDeny, setToDeny] = useState<DlpAccessRequest | null>(null);
  const [note, setNote] = useState('');
  const [denying, setDenying] = useState(false);

  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: [...ACCESS_REQUESTS_QUERY_KEY, status],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        listDlpAccessRequests({
          ...(status !== 'ALL' && { status }),
          ...(pageParam && { cursor: pageParam }),
        }),
      getNextPageParam: page => page.nextCursor,
    });
  const reload = (): void => {
    void queryClient.invalidateQueries({ queryKey: ACCESS_REQUESTS_QUERY_KEY });
    // An approval makes a grant: the access list shows it.
    void queryClient.invalidateQueries({ queryKey: ['dlp', 'grants'] });
  };

  const rows = useMemo<RequestTableRow[]>(
    () =>
      (data?.pages ?? []).flatMap(page =>
        page.requests.map(request => ({
          id: request.id,
          requester: names.userName(request.requesterId),
          piiType: piiTypeLabel(request.piiType),
          // Where the value sits, then the kind of text it was seen in.
          place: [
            // A thread is named by its channel; other places by their own name.
            request.contextType === 'CONVERSATION' && request.channelId
              ? `Thread in ${names.scopeName('CHANNEL', request.channelId).replace(/^Channel: /, 'channel ')}`
              : names.scopeName(request.contextType, request.contextId),
            entityLabel(request.entityType),
          ].join(' · '),
          // The backend builds the link (a ticket's is the one its notifications use); the local
          // one is the fallback for an answer without it.
          placePath: request.link ?? requestPlacePath(request),
          reason: request.reason,
          requestedAt: formatDateTime(request.createdAt),
          status: requestStatusLabel(request.status),
          decided: request.decidedBy
            ? [
                names.userName(request.decidedBy),
                request.decidedAt ? formatDateTime(request.decidedAt) : '',
                request.decisionNote ? `Note: ${request.decisionNote}` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : '',
          pending: request.status === 'PENDING',
          request,
        })),
      ),
    [data, names],
  );

  const columns = useMemo<ColumnDef<RequestTableRow>[]>(
    () => [
      { field: 'requester', header: 'Requester' },
      { field: 'piiType', header: 'Type of value' },
      {
        field: 'place',
        header: 'Place',
        renderCell: (value, row): ReactElement => (
          <span className='flex flex-col gap-0.5'>
            <span>{String(value)}</span>
            {row.placePath && (
              <Link to={row.placePath} className='text-xs text-primary hover:underline'>
                {row.request.ticketId
                  ? 'Open ticket'
                  : row.request.contextType === 'CONVERSATION'
                    ? 'Open thread'
                    : 'Open channel'}
              </Link>
            )}
          </span>
        ),
      },
      {
        field: 'reason',
        header: 'Reason',
        minWidth: '220px',
        renderCell: (value): ReactElement => (
          <span className='whitespace-pre-wrap wrap-break-word'>{String(value)}</span>
        ),
      },
      { field: 'requestedAt', header: 'Requested on', minWidth: '150px' },
      { field: 'status', header: 'Status' },
      { field: 'decided', header: 'Decided by' },
      {
        field: 'pending',
        header: '',
        renderCell: (_value, row): ReactElement | null =>
          row.pending ? (
            <span className='flex gap-1'>
              <Button size='sm' onClick={(): void => setToApprove(row.request)}>
                Approve
              </Button>
              <Button
                variant='ghost'
                size='sm'
                onClick={(): void => {
                  setNote('');
                  setToDeny(row.request);
                }}
              >
                Deny
              </Button>
            </span>
          ) : null,
      },
    ],
    [],
  );

  const deny = async (): Promise<void> => {
    if (!toDeny) {
      return;
    }
    setDenying(true);
    try {
      await denyDlpAccessRequest(toDeny.id, note);
      toast.success('Request denied');
      setToDeny(null);
      reload();
    } catch (error) {
      if (dlpErrorCode(error) === 'ALREADY_DECIDED') {
        toast.error('Someone already decided this request');
        setToDeny(null);
        reload();
      } else {
        toast.error('The request could not be denied. Try again.');
      }
    } finally {
      setDenying(false);
    }
  };

  return (
    <div className='flex flex-col gap-3'>
      <Tabs
        items={STATUS_TABS}
        activeId={status}
        onSelect={(id): void => setStatus(id as StatusFilter)}
      />
      <p className='text-sm text-muted-foreground'>
        A person who can open a message or ticket but was refused a hidden value in it can ask for
        access here. Approving gives them access like any other row under Reveal access.
      </p>
      <Table
        data={rows}
        columns={columns}
        idField='id'
        size='sm'
        isLoading={isLoading}
        emptyState={
          <p className='py-6 text-center text-sm text-muted-foreground'>
            {status === 'PENDING' ? 'No requests are waiting.' : 'No requests here.'}
          </p>
        }
        {...(isError && {
          errorState: (
            <div className='flex items-center justify-center gap-3 py-6'>
              <p className='text-sm text-muted-foreground'>The requests could not be loaded.</p>
              <Button variant='outline' size='sm' onClick={(): void => void refetch()}>
                Try again
              </Button>
            </div>
          ),
        })}
      />
      {hasNextPage && (
        <div className='flex justify-center'>
          <Button
            variant='outline'
            size='sm'
            loading={isFetchingNextPage}
            onClick={(): void => void fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      )}

      {toApprove && (
        <GiveAccessDialog
          // Fresh for each request: the dialog starts from that request's own values.
          key={toApprove.id}
          open
          onOpenChange={(open): void => {
            if (!open) {
              setToApprove(null);
            }
          }}
          names={names}
          onCreated={reload}
          request={toApprove}
        />
      )}

      <Dialog
        open={toDeny !== null}
        onOpenChange={(open): void => {
          if (!open) {
            setToDeny(null);
          }
        }}
        title='Deny this request?'
        description='The requester is told the request was denied.'
        className='w-full max-w-md'
      >
        {/* The Dialog's own title and description are for screen readers only: show them here. */}
        <div className='flex flex-col gap-4 p-6'>
          <div className='flex flex-col gap-1.5'>
            <h2 className='text-base font-semibold text-foreground'>Deny this request?</h2>
            {toDeny && (
              <p className='text-sm text-muted-foreground'>
                {names.userName(toDeny.requesterId)} asked to see{' '}
                {piiTypeLabel(toDeny.piiType).toLowerCase()} values. They are told it was denied,
                with your note if you add one.
              </p>
            )}
          </div>
          <div className='flex flex-col gap-1.5'>
            <label htmlFor='dlp-deny-note' className='text-sm font-medium text-foreground'>
              Note (optional)
            </label>
            <Textarea
              id='dlp-deny-note'
              value={note}
              maxLength={NOTE_MAX}
              rows={3}
              onChange={(event): void => setNote(event.target.value)}
            />
            <span className='self-end text-xs text-muted-foreground'>
              {note.trim().length}/{NOTE_MAX}
            </span>
          </div>
          <div className='flex justify-end gap-2'>
            <Button variant='outline' size='sm' onClick={(): void => setToDeny(null)}>
              Cancel
            </Button>
            <Button
              variant='destructive'
              size='sm'
              loading={denying}
              onClick={(): void => void deny()}
            >
              Deny
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
