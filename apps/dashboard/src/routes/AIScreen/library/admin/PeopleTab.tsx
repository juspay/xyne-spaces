import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { listPlatformAdmins } from '@/services/claw/clawAdminService';
import { PersonRow } from '../agents/detail/people/PersonRow';
import { TabMessage } from './components/TabMessage';
import { platformAdminsKey } from './hooks/adminQueryKeys';

/**
 * The organization's admins, read-only. Admins are the Claw data plane's list for the org, added
 * and removed on Claw's Organization page with an admin's passkey, not here.
 */
export function PeopleTab({ userId }: { userId: string }): ReactElement {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: platformAdminsKey(),
    queryFn: () => listPlatformAdmins(userId),
    enabled: Boolean(userId),
  });

  const admins = data ?? [];

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-6'>
      <p className='text-sm text-muted-foreground'>
        Your organization&apos;s admins: they review requests and manage the organization&apos;s
        agents and credentials. Add or remove them on Claw&apos;s Organization page, with your
        passkey.
      </p>

      {isPending ? (
        <div className='flex flex-col gap-2'>
          {[0, 1, 2].map(i => (
            <Skeleton key={i} className='h-[4.5rem] w-full rounded-2xl' />
          ))}
        </div>
      ) : isError ? (
        <div className='flex flex-col items-center gap-3 py-8'>
          <p className='text-sm text-muted-foreground'>Could not load the admins.</p>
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
        <TabMessage>No admins yet.</TabMessage>
      ) : (
        <div className='overflow-hidden rounded-2xl border border-border bg-card'>
          {admins.map(admin => (
            <PersonRow
              key={admin.id}
              userId={admin.userId}
              name={admin.user.name || admin.user.email}
              detail={admin.user.email}
            />
          ))}
        </div>
      )}
    </div>
  );
}
