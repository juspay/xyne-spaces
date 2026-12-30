import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '../../components/ui/Button/Button';
import { Dialog } from '../../components/ui/Dialog/Dialog';
import { Switch } from '../../components/ui/Switch';
import { Table } from '../../components/ui/Table';
import type { ColumnDef } from '../../components/ui/Table';
import { piiTypeLabel } from '../../components/ui/PiiChip';
import { listDlpGrants, revokeDlpGrant, type DlpGrant } from '../../services/dlpService';
import { formatDateTime, revokeReasonLabel, sourceLabel } from './DataProtectionScreen.utils';
import { GiveAccessDialog } from './GiveAccessDialog';
import { useDlpNames } from './useDlpNames';

type GrantTableRow = {
  id: string;
  who: string;
  where: string;
  piiType: string;
  source: string;
  givenBy: string;
  givenAt: string;
  /** Empty when the access has no end date. */
  until: string;
  /** Empty for an active grant. */
  revoked: string;
  active: boolean;
};

/** Who may see hidden values, and where. */
export function GrantsTab(): ReactElement {
  const names = useDlpNames();
  const queryClient = useQueryClient();
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [giveOpen, setGiveOpen] = useState(false);
  const [toRevoke, setToRevoke] = useState<GrantTableRow | null>(null);
  const [revoking, setRevoking] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['dlp', 'grants', includeRevoked],
    queryFn: () => listDlpGrants(includeRevoked),
  });
  const reload = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['dlp', 'grants'] });
  };

  const rows = useMemo<GrantTableRow[]>(
    () =>
      (data ?? []).map((grant: DlpGrant) => {
        const revokedBy =
          grant.revokedBy === 'system'
            ? 'Automatic'
            : grant.revokedBy
              ? names.userName(grant.revokedBy)
              : '';
        return {
          id: grant.id,
          who:
            grant.subjectType === 'GROUP'
              ? `Group: ${names.groupName(grant.userGroupId ?? '')}`
              : names.userName(grant.userId ?? ''),
          where: names.scopeName(grant.scopeType, grant.scopeId),
          piiType: piiTypeLabel(grant.piiType),
          source: sourceLabel(grant.source),
          givenBy: names.userName(grant.createdBy),
          givenAt: formatDateTime(grant.createdAt),
          until: grant.expiresAt ? formatDateTime(grant.expiresAt) : '',
          revoked: grant.revokedAt
            ? [formatDateTime(grant.revokedAt), revokedBy, revokeReasonLabel(grant.revokeReason)]
                .filter(Boolean)
                .join(' · ')
            : '',
          active: !grant.revokedAt,
        };
      }),
    [data, names],
  );

  const columns = useMemo<ColumnDef<GrantTableRow>[]>(
    () => [
      { field: 'who', header: 'Who' },
      { field: 'where', header: 'Where' },
      { field: 'piiType', header: 'Type of value' },
      { field: 'source', header: 'Source' },
      { field: 'givenBy', header: 'Given by' },
      { field: 'givenAt', header: 'Given on', minWidth: '150px' },
      { field: 'until', header: 'Until', minWidth: '150px' },
      ...(includeRevoked
        ? [{ field: 'revoked', header: 'Revoked' } satisfies ColumnDef<GrantTableRow>]
        : []),
      {
        field: 'active',
        header: '',
        renderCell: (_value, row): ReactElement | null =>
          row.active ? (
            <Button variant='ghost' size='sm' onClick={(): void => setToRevoke(row)}>
              Revoke
            </Button>
          ) : null,
      },
    ],
    [includeRevoked],
  );

  const revoke = async (): Promise<void> => {
    if (!toRevoke) {
      return;
    }
    setRevoking(true);
    try {
      await revokeDlpGrant(toRevoke.id);
      toast.success('Access revoked');
      setToRevoke(null);
      reload();
    } catch {
      toast.error('The access could not be revoked. Try again.');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Switch
          checked={includeRevoked}
          onCheckedChange={setIncludeRevoked}
          label='Show revoked access'
        />
        <Button size='sm' onClick={(): void => setGiveOpen(true)}>
          Give access
        </Button>
      </div>
      <p className='text-sm text-muted-foreground'>
        Some people can already see a value without a row here: the person who sent it, and the
        ticket&apos;s creator and assignee. Channel admins and workspace owners are not included and
        need a row of their own.
      </p>
      <Table
        data={rows}
        columns={columns}
        idField='id'
        size='sm'
        isLoading={isLoading}
        rowClassName={(row): string => (row.active ? '' : 'text-muted-foreground')}
        emptyState={
          <p className='py-6 text-center text-sm text-muted-foreground'>
            Nobody has been given access yet. Use “Give access” to add a person or a group.
          </p>
        }
        {...(isError && {
          errorState: (
            <div className='flex items-center justify-center gap-3 py-6'>
              <p className='text-sm text-muted-foreground'>The list could not be loaded.</p>
              <Button variant='outline' size='sm' onClick={(): void => void refetch()}>
                Try again
              </Button>
            </div>
          ),
        })}
      />

      <GiveAccessDialog
        open={giveOpen}
        onOpenChange={setGiveOpen}
        names={names}
        onCreated={reload}
      />

      <Dialog
        open={toRevoke !== null}
        onOpenChange={(open): void => {
          if (!open) {
            setToRevoke(null);
          }
        }}
        title='Revoke this access?'
        description={
          toRevoke
            ? `${toRevoke.who} will no longer see hidden values through this access (${toRevoke.where}). You can give it again later.`
            : ''
        }
        className='w-full max-w-md'
      >
        {/* The Dialog's own title and description are for screen readers only: show them here. */}
        <div className='flex flex-col gap-1.5 px-6 pt-6'>
          <h2 className='text-base font-semibold text-foreground'>Revoke this access?</h2>
          {toRevoke && (
            <p className='text-sm text-muted-foreground'>
              {toRevoke.who} will no longer see hidden values through this access ({toRevoke.where}
              ). You can give it again later.
            </p>
          )}
        </div>
        <div className='flex justify-end gap-2 p-6'>
          <Button variant='outline' size='sm' onClick={(): void => setToRevoke(null)}>
            Cancel
          </Button>
          <Button
            variant='destructive'
            size='sm'
            loading={revoking}
            onClick={(): void => void revoke()}
          >
            Revoke
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
