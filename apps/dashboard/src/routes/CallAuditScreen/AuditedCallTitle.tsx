import type { ReactElement } from 'react';
import { UNMATCHED_AGENT } from '@xyne/shared';
import { FileMusicNote } from '@xyne/icons';
import { useUsersById } from '@/hooks/useUsers';
import type { AuditedCall } from '@/services/clients/callAuditApi';
import { formatDate, formatTimeAmPm } from '@/utils/dateUtils';
import { getUserDisplayName } from '@/utils/userDisplayName';
import { AgentAvatar } from './AgentPicker';
import { useAgentName } from './useAgentName';

/** Whose call it was, with whom and when. For an uploaded recording: its file, and who uploaded it. */
export const AuditedCallTitle = ({
  call: { call, recording },
}: {
  call: Pick<AuditedCall, 'call' | 'recording'>;
}): ReactElement => {
  const agentName = useAgentName();
  const usersById = useUsersById();

  if (recording) {
    const uploadedAt = new Date(recording.createdAt);
    return (
      <span className='flex min-w-0 items-center gap-2.5'>
        <FileMusicNote className='size-5 shrink-0 text-muted-foreground' aria-hidden />
        <span className='flex min-w-0 flex-col text-sm'>
          <span className='truncate font-medium text-foreground'>{recording.fileName}</span>
          <span className='truncate text-muted-foreground'>
            Uploaded by {getUserDisplayName(usersById.get(recording.uploadedBy))},{' '}
            {formatDate(uploadedAt)}, {formatTimeAmPm(uploadedAt)}
          </span>
        </span>
      </span>
    );
  }
  if (!call) {
    return <span className='text-sm text-muted-foreground'>A call that has left this desk</span>;
  }

  const startedAt = new Date(call.startedAt);
  // All there is to tell unmatched agents apart.
  const providerAgent = call.agentId === UNMATCHED_AGENT ? call.providerAgent : null;
  return (
    <span className='flex min-w-0 items-center gap-2.5'>
      <AgentAvatar agentId={call.agentId} />
      <span className='flex min-w-0 flex-col text-sm'>
        <span className='truncate font-medium text-foreground'>
          {[agentName(call.agentId), providerAgent].filter(Boolean).join(' ')}
        </span>
        <span className='truncate tabular-nums text-muted-foreground'>
          {call.customerNumber ?? 'Unknown number'}, {formatDate(startedAt)},{' '}
          {formatTimeAmPm(startedAt)}
        </span>
      </span>
    </span>
  );
};
