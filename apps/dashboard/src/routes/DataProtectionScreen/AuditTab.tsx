import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button } from '../../components/ui/Button/Button';
import { Table } from '../../components/ui/Table';
import type { ColumnDef } from '../../components/ui/Table';
import { Tabs } from '../../components/ui/Tabs';
import { piiTypeLabel } from '../../components/ui/PiiChip';
import { useUsersById } from '../../hooks/useUsers';
import { listDlpAudit } from '../../services/dlpService';
import { auditReasonLabel, entityLabel, formatDateTime } from './DataProtectionScreen.utils';

type DecisionFilter = 'ALL' | 'ALLOWED' | 'DENIED';
const DECISION_TABS = [
  { id: 'ALL', label: 'All' },
  { id: 'ALLOWED', label: 'Allowed' },
  { id: 'DENIED', label: 'Denied' },
] as const;

type AuditTableRow = {
  id: string;
  when: string;
  who: string;
  piiType: string;
  where: string;
  decision: string;
  reason: string;
  reference: string;
};

const COLUMNS: ColumnDef<AuditTableRow>[] = [
  { field: 'when', header: 'When', minWidth: '160px' },
  { field: 'who', header: 'Who' },
  { field: 'piiType', header: 'Type of value' },
  { field: 'where', header: 'Where' },
  {
    field: 'decision',
    header: 'Result',
    renderCell: (value): ReactElement => (
      <span className={value === 'Denied' ? 'text-destructive' : 'text-foreground'}>
        {String(value)}
      </span>
    ),
  },
  { field: 'reason', header: 'Why' },
  {
    field: 'reference',
    header: 'Reference',
    renderCell: (value): ReactElement => (
      <span className='font-mono text-xs text-muted-foreground'>{String(value)}</span>
    ),
  },
];

/** Every attempt to see a hidden value, allowed or denied, newest first. */
export function AuditTab(): ReactElement {
  const usersById = useUsersById();
  const [decision, setDecision] = useState<DecisionFilter>('ALL');
  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: ['dlp', 'audit', decision],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        listDlpAudit({
          ...(decision !== 'ALL' && { decision }),
          ...(pageParam && { cursor: pageParam }),
        }),
      getNextPageParam: page => page.nextCursor,
    });

  const rows = useMemo<AuditTableRow[]>(
    () =>
      (data?.pages ?? []).flatMap(page =>
        page.rows.map(row => ({
          id: row.id,
          when: formatDateTime(row.createdAt),
          who:
            row.actorUserId === 'system'
              ? 'Automatic'
              : (usersById.get(row.actorUserId)?.name ?? row.actorUserId),
          piiType: row.piiType ? piiTypeLabel(row.piiType) : '',
          where: entityLabel(row.entityType),
          decision: row.decision === 'ALLOWED' ? 'Allowed' : 'Denied',
          reason: auditReasonLabel(row),
          // Only the id part of a token is ever returned; shortened, it is enough to match rows.
          reference: row.tokenId ? `${row.tokenId.slice(0, 8)}…` : '',
        })),
      ),
    [data, usersById],
  );

  return (
    <div className='flex flex-col gap-3'>
      <Tabs
        items={DECISION_TABS}
        activeId={decision}
        onSelect={(id): void => setDecision(id as DecisionFilter)}
      />
      <Table
        data={rows}
        columns={COLUMNS}
        idField='id'
        size='sm'
        isLoading={isLoading}
        emptyState={
          <p className='py-6 text-center text-sm text-muted-foreground'>
            Nobody has tried to see a hidden value yet.
          </p>
        }
        {...(isError && {
          errorState: (
            <div className='flex items-center justify-center gap-3 py-6'>
              <p className='text-sm text-muted-foreground'>The log could not be loaded.</p>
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
    </div>
  );
}
