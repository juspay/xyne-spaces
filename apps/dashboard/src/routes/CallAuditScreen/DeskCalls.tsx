import type { ReactElement, ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Skeleton } from '@/components/ui/Skeleton';
import type { AuditCalls } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { pluralize } from './callAudit.utils';
import { DeskCallList } from './DeskCallList';
import { LoadError } from './LoadError';

const Message = ({ children }: { children: ReactNode }): ReactElement => (
  <div className='rounded-lg border border-dashed border-border px-4 py-12 text-center text-sm text-muted-foreground'>
    {children}
  </div>
);

interface DeskCallsProps {
  calls: UseQueryResult<AuditCalls>;
  hasDesk: boolean;
  hasAgents: boolean;
  /** Only the calls of some days are listed. */
  byDate: boolean;
  agentName: (agentId: string) => string;
  uncheckedIds: ReadonlySet<string>;
  onUncheckedIdsChange: (callIds: ReadonlySet<string>) => void;
}

/** The picked agents' calls, or why there are none to show. */
export const DeskCalls = ({
  calls,
  hasDesk,
  hasAgents,
  byDate,
  ...listProps
}: DeskCallsProps): ReactElement => {
  if (!hasDesk) return <Message>Pick a desk to see its calls</Message>;
  if (!hasAgents) return <Message>Pick an agent to see their calls</Message>;

  if (calls.data && calls.data.calls.length > 0) {
    return (
      <div
        className={cn('transition-opacity', calls.isPlaceholderData && 'opacity-60')}
        aria-busy={calls.isPlaceholderData}
      >
        <DeskCallList result={calls.data} {...listProps} />
      </div>
    );
  }

  if (calls.data) {
    return (
      <Message>
        <p className='font-medium text-foreground'>No recorded calls</p>
        <p className='mt-1'>
          {calls.data.skipped > 0
            ? `${pluralize(calls.data.skipped, 'call')} found, but missed or without a recording.`
            : `Try ${byDate ? 'other dates or ' : ''}another agent.`}
        </p>
      </Message>
    );
  }

  if (calls.isError) {
    return (
      <Message>
        <LoadError what='calls' onRetry={() => void calls.refetch()} />
      </Message>
    );
  }

  return (
    <div className='flex flex-col gap-2' role='status' aria-label='Loading calls'>
      <Skeleton className='h-11 w-full' />
      <Skeleton className='h-11 w-full' />
      <Skeleton className='h-11 w-full' />
    </div>
  );
};
