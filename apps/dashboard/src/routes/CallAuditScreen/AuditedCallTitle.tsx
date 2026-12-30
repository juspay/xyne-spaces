import type { ReactElement } from 'react';
import { FileMusicNote } from '@xyne/icons';
import type { AuditedCall } from '@/services/clients/callAuditApi';
import { AgentAvatar } from './AgentPicker';
import { whenText } from './auditResults.utils';
import { useCallAgentName } from './useAgentName';

/** Whose call it was, with whom and when. For an uploaded recording: its file, and when it was uploaded. */
export const AuditedCallTitle = ({
  call: { call, recording },
}: {
  call: Pick<AuditedCall, 'call' | 'recording'>;
}): ReactElement | null => {
  const agentName = useCallAgentName();
  if (!call && !recording) return null;

  return (
    <div className='flex min-w-0 flex-col gap-0.5'>
      <h2 className='flex min-w-0 items-center gap-2 text-base font-semibold text-foreground'>
        {call ? (
          <AgentAvatar agentId={call.agentId} />
        ) : (
          <FileMusicNote className='size-5 shrink-0 text-muted-foreground' aria-hidden />
        )}
        <span className='truncate'>{call ? agentName(call) : recording?.fileName}</span>
      </h2>
      <p className='text-sm tabular-nums text-muted-foreground'>
        {call
          ? `${call.customerNumber ?? 'Unknown number'} · ${whenText(call.startedAt)}`
          : recording && `Uploaded ${whenText(recording.createdAt)}`}
      </p>
    </div>
  );
};
