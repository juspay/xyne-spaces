import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/utils/toast';
import { UserPlus } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@xyne/ui/components/skeleton';
import { ConfirmDialog } from '@/components/ClawAgents/ConfirmDialog';
import { useAuth } from '@/hooks/useAuth';
import { useClawUserId } from '@/hooks/useIsClawAdmin';
import {
  grantPlatformAdmin,
  listPlatformAdmins,
  revokePlatformAdmin,
} from '@/services/claw/clawAdminService';
import type { PlatformAdmin } from '@/services/claw/clawAdminTypes';
import { clawErrorText } from '@/services/claw/clawRequest';
import { AddMemberDialog } from '../agents/detail/people/AddMemberDialog';
import { PersonRow } from '../agents/detail/people/PersonRow';
import { TabMessage } from './components/TabMessage';
import { platformAdminsKey } from './hooks/adminQueryKeys';

export function PeopleTab({ userId }: { userId: string }): ReactElement {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const clawUserId = useClawUserId();
  const [adding, setAdding] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<PlatformAdmin | null>(null);

  const { data, isPending, isError, refetch } = useQuery({
    queryKey: platformAdminsKey(),
    queryFn: () => listPlatformAdmins(userId),
    enabled: Boolean(userId),
  });

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: platformAdminsKey() });
    void queryClient.invalidateQueries({ queryKey: ['claw-admin-access'] });
  };

  const grant = useMutation({
    mutationFn: (target: string) => grantPlatformAdmin(userId, target),
    onSuccess: () => toast.success('Platform admin added'),
    onError: error => toast.error(clawErrorText(error, 'Could not add the admin')),
    onSettled: refresh,
  });

  const revoke = useMutation({
    mutationFn: (admin: PlatformAdmin) => revokePlatformAdmin(userId, admin.userId),
    onMutate: async admin => {
      await queryClient.cancelQueries({ queryKey: platformAdminsKey() });
      const previous = queryClient.getQueryData<PlatformAdmin[]>(platformAdminsKey());
      queryClient.setQueryData<PlatformAdmin[]>(platformAdminsKey(), old =>
        (old ?? []).filter(row => row.id !== admin.id),
      );
      setRevokeTarget(null);
      return { previous };
    },
    onSuccess: () => toast.success('Platform admin revoked'),
    onError: (error, _admin, context) => {
      queryClient.setQueryData(platformAdminsKey(), context?.previous);
      toast.error(clawErrorText(error, 'Could not revoke the admin'));
    },
    onSettled: refresh,
  });

  // Spaces and claw ids can differ, so also match on email.
  const isSelf = (admin: PlatformAdmin): boolean =>
    admin.userId === clawUserId || (!!user?.email && admin.user.email === user.email);

  const admins = data ?? [];

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6'>
      <div className='flex items-center gap-4'>
        <p className='min-w-0 flex-1 text-sm text-muted-foreground'>
          Platform admins can review requests, manage every agent, and configure global MCP
          credentials across all organisations.
        </p>
        <Button
          size='lg'
          onClick={() => setAdding(true)}
          className='shrink-0 gap-2'
          data-track-category='Claw Admin'
          data-track-name='Admin people: add admin'
        >
          <UserPlus className='size-4' aria-hidden />
          Add admin
        </Button>
      </div>

      {isPending ? (
        <div className='flex flex-col gap-2'>
          {[0, 1, 2].map(i => (
            <Skeleton key={i} className='h-[4.5rem] w-full rounded-2xl' />
          ))}
        </div>
      ) : isError ? (
        <div className='flex flex-col items-center gap-3 py-8'>
          <p className='text-sm text-muted-foreground'>Could not load platform admins.</p>
          <Button
            variant='outline'
            size='default'
            onClick={() => void refetch()}
            data-track-category='Claw Admin'
            data-track-name='Admin people: retry'
          >
            Retry
          </Button>
        </div>
      ) : admins.length === 0 ? (
        <TabMessage>No platform admins yet.</TabMessage>
      ) : (
        <div className='overflow-hidden rounded-2xl border border-border bg-card'>
          {admins.map(admin => (
            <PersonRow
              key={admin.id}
              userId={admin.userId}
              name={admin.user.name || admin.user.email}
              detail={`${admin.user.email} · Granted ${new Date(admin.createdAt).toLocaleDateString()}`}
              trailing={
                isSelf(admin) ? undefined : (
                  <Button
                    variant='ghost'
                    size='default'
                    onClick={() => setRevokeTarget(admin)}
                    data-track-category='Claw Admin'
                    data-track-name='Admin people: revoke admin'
                  >
                    Revoke
                  </Button>
                )
              }
            />
          ))}
        </div>
      )}

      <AddMemberDialog
        open={adding}
        onOpenChange={setAdding}
        existingUserIds={new Set(admins.map(admin => admin.userId))}
        defaultRole='VIEWER'
        saving={grant.isPending}
        hideRole
        title='Add platform admin'
        description='Search for someone to give platform-wide admin access.'
        onAdd={person => {
          grant.mutate(person.id);
          setAdding(false);
        }}
      />

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={open => {
          if (!open) setRevokeTarget(null);
        }}
        title='Revoke platform admin?'
        description={`${revokeTarget?.user.name || revokeTarget?.user.email} will lose admin access across the platform.`}
        confirmLabel='Revoke'
        danger
        trackCategory='Claw Admin'
        onConfirm={() => revokeTarget && revoke.mutate(revokeTarget)}
      />
    </div>
  );
}
