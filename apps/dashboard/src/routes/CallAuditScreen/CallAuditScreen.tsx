import type { ReactElement, ReactNode } from 'react';
import { Outlet } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ClipboardCheck } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { CALL_AUDIT_QUERY_KEYS, listAuditDesks } from '@/services/clients/callAuditApi';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

const ScreenMessage = ({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}): ReactElement => (
  <div className='flex h-full flex-col items-center justify-center gap-4 px-4 text-center'>
    <ClipboardCheck className='size-8 text-muted-foreground' aria-hidden />
    <div className='flex flex-col gap-1'>
      <h1 className='text-base font-semibold text-foreground'>{title}</h1>
      <p className='max-w-md text-sm text-muted-foreground'>{description}</p>
    </div>
    {children}
  </div>
);

/**
 * Call Audit: check a call desk's recorded calls against a rule book, and see what was found. For
 * whoever manages a call desk. Its pages (the routes under it) get the desks as their outlet context.
 */
export default function CallAuditScreen(): ReactElement {
  const desks = useQuery({ queryKey: CALL_AUDIT_QUERY_KEYS.desks, queryFn: listAuditDesks });

  const renderScreen = (): ReactElement => {
    if (desks.data && desks.data.length > 0) return <Outlet context={desks.data} />;
    if (desks.data) {
      return (
        <ScreenMessage
          title='You do not manage any call desks'
          description="Only a call desk's owner and admins can audit its calls. Ask one of them to make you an admin of the desk."
        />
      );
    }
    if (desks.isError) {
      return (
        <ScreenMessage
          title='Could not load your call desks'
          description='Check your connection and try again.'
        >
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => void desks.refetch()}
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Retry_Desks'
          >
            Try again
          </Button>
        </ScreenMessage>
      );
    }
    return (
      <div
        className='mx-auto flex w-full max-w-[800px] flex-col gap-5 px-4 pt-5 md:px-6'
        role='status'
        aria-label='Loading call desks'
      >
        <Skeleton className='h-12 w-64' />
        <Skeleton className='h-36 w-full' />
        <Skeleton className='h-32 w-full' />
      </div>
    );
  };

  return (
    <div className='bg-background flex h-full w-full flex-col overflow-hidden shadow-md md:rounded-2xl'>
      {renderScreen()}
    </div>
  );
}
