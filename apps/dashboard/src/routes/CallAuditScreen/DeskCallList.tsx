import type { ReactElement } from 'react';
import { CALL_AUDIT_RUN_LIMITS, UNMATCHED_AGENT } from '@xyne/shared';
import { Checkbox } from '@/components/ui/Checkbox/Checkbox';
import { TruncatedTooltip } from '@/components/ui/Tooltip';
import { usePlatform } from '@/hooks/usePlatform';
import type { AuditCall, AuditCalls } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { formatDate, formatTimeAmPm } from '@/utils/dateUtils';
import { AgentAvatar } from './AgentPicker';
import { CALL_AUDIT_TRACK, pluralize } from './callAudit.utils';

interface CallRowProps {
  call: AuditCall;
  agentName: string;
  checked: boolean;
  onToggle: () => void;
}

const CallRow = ({ call, agentName, checked, onToggle }: CallRowProps): ReactElement => {
  const checkboxId = `audit-call-${call.id}`;
  const startedAt = new Date(call.startedAt);
  // All there is to tell unmatched agents apart.
  const providerAgent = call.agentId === UNMATCHED_AGENT ? (call.providerAgent ?? '') : '';

  return (
    <li className='flex items-center gap-3 px-4 transition-colors'>
      <Checkbox
        id={checkboxId}
        label=''
        checked={checked}
        onChange={onToggle}
        data-track-category={CALL_AUDIT_TRACK}
        data-track-name='Toggle_Call'
      />
      {/* Two lines on a phone: agent and duration, then number and time. One line from md up. */}
      <label
        htmlFor={checkboxId}
        className='grid min-w-0 flex-1 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2.5 text-sm text-muted-foreground md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)_4rem]'
      >
        <span className='flex min-w-0 items-center gap-2'>
          <AgentAvatar agentId={call.agentId} />
          <TruncatedTooltip content={`${agentName} ${providerAgent}`.trim()}>
            <span className='truncate'>
              <span className='font-medium text-foreground'>{agentName}</span> {providerAgent}
            </span>
          </TruncatedTooltip>
        </span>
        <span className='text-right tabular-nums md:order-last'>{call.duration ?? '-'}</span>
        <span className='col-span-2 flex justify-between gap-4 md:contents'>
          <span className='truncate tabular-nums'>{call.customerNumber ?? 'Unknown number'}</span>
          <span className='shrink-0 tabular-nums'>
            {formatDate(startedAt)}, {formatTimeAmPm(startedAt)}
          </span>
        </span>
      </label>
    </li>
  );
};

interface DeskCallListProps {
  result: AuditCalls;
  agentName: (agentId: string) => string;
  uncheckedIds: ReadonlySet<string>;
  onUncheckedIdsChange: (callIds: ReadonlySet<string>) => void;
}

/** The calls a run would take. All are checked to begin with. */
export const DeskCallList = ({
  result: { calls, skipped, hasMore },
  agentName,
  uncheckedIds,
  onUncheckedIdsChange,
}: DeskCallListProps): ReactElement => {
  const { isMobile } = usePlatform();
  const checkedCount = calls.filter(call => !uncheckedIds.has(call.id)).length;
  const allChecked = checkedCount === calls.length;

  const toggle = (callId: string): void => {
    const next = new Set(uncheckedIds);
    if (!next.delete(callId)) next.add(callId);
    onUncheckedIdsChange(next);
  };

  return (
    <div className='flex flex-col gap-2'>
      <div className='overflow-hidden rounded-lg border border-border'>
        <div className='border-b border-border bg-muted/40 px-4 py-2.5'>
          <Checkbox
            label={`${checkedCount} of ${pluralize(calls.length, 'call')} selected`}
            checked={allChecked}
            indeterminate={checkedCount > 0 && !allChecked}
            onChange={() =>
              onUncheckedIdsChange(new Set(allChecked ? calls.map(call => call.id) : []))
            }
            data-track-category={CALL_AUDIT_TRACK}
            data-track-name='Toggle_All_Calls'
          />
        </div>
        <ul className={cn('divide-y divide-border', !isMobile && '*:hover:bg-accent/50')}>
          {calls.map(call => (
            <CallRow
              key={call.id}
              call={call}
              agentName={agentName(call.agentId)}
              checked={!uncheckedIds.has(call.id)}
              onToggle={() => toggle(call.id)}
            />
          ))}
        </ul>
      </div>
      {hasMore && (
        <p className='text-xs text-muted-foreground'>
          There are more calls. These are the newest {calls.length}; one run takes up to{' '}
          {CALL_AUDIT_RUN_LIMITS.calls}.
        </p>
      )}
      {skipped > 0 && (
        <p className='text-xs text-muted-foreground'>
          {pluralize(skipped, 'call')} left out: missed, or without a recording.
        </p>
      )}
    </div>
  );
};
