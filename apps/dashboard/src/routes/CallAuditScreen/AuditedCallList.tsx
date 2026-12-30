import { useEffect, useRef, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from '@xyne/icons';
import { usePlatform } from '@/hooks/usePlatform';
import type { AuditedCallSummary } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { AgentAvatar } from './AgentPicker';
import { callFinding, whenText, type AgentCalls } from './auditResults.utils';
import { CALL_AUDIT_TRACK, pluralize } from './callAudit.utils';
import { FindingIcon } from './FindingText';
import { useCallAgentName } from './useAgentName';
import type { useOpenCall } from './useOpenCall';

/** The link that opens a call, so that closing the call can give the focus back to it. */
const rowId = (callId: string): string => `audited-call-${callId}`;

/** Two lines on a phone: with whom and when, then what was found. One line from md up. */
const ROW =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm text-muted-foreground';

/** With whom and when the call was, or which file it is, and what was found. */
const CallRow = ({
  call,
  rule,
}: {
  call: AuditedCallSummary;
  /** Of the rules it broke, the one to name. */
  rule: string | null;
}): ReactElement => {
  const { tone, text } = callFinding(call);
  const more = call.brokenRules.length - 1;
  return (
    <>
      {(call.call || call.recording) && (
        <span
          className={cn(
            'truncate font-medium tabular-nums text-foreground',
            call.recording && 'max-md:col-span-2',
          )}
        >
          {call.recording?.fileName ?? call.call?.customerNumber ?? 'Unknown number'}
        </span>
      )}
      {call.call && (
        <span className='tabular-nums max-md:text-xs md:order-1'>
          {whenText(call.call.startedAt)}
        </span>
      )}
      {(call.call || call.recording) && (
        <ChevronRight className='size-4 max-md:hidden md:order-2' aria-hidden />
      )}
      <span
        className='flex min-w-0 items-center gap-1.5 max-md:col-span-2'
        title={call.brokenRules.join('\n') || undefined}
      >
        <FindingIcon tone={tone} />
        <span className='truncate'>{rule ?? text}</span>
        {more > 0 && <span className='shrink-0 text-xs'>+{more} more</span>}
      </span>
    </>
  );
};

interface AuditedCallListProps {
  groups: AgentCalls[];
  /** When these are the calls that broke a rule: its name. */
  rule: string | null;
  openCall: ReturnType<typeof useOpenCall>;
}

/** Calls of an audit, agent by agent. */
export const AuditedCallList = ({
  groups,
  rule,
  openCall: { openId, linkTo },
}: AuditedCallListProps): ReactElement => {
  const { isMobile } = usePlatform();
  const agentName = useCallAgentName();
  const lastOpenId = useRef(openId);

  useEffect(() => {
    // The open call can be far down, when a link opened it or after going on to the next.
    if (openId) document.getElementById(rowId(openId))?.scrollIntoView({ block: 'nearest' });
    // Closing it gives the focus back to its row.
    else if (lastOpenId.current) {
      document.getElementById(rowId(lastOpenId.current))?.focus({ preventScroll: true });
    }
    lastOpenId.current = openId;
  }, [openId]);

  return (
    <div className='divide-y divide-border'>
      {groups.map(({ key, agent, calls }) => (
        <section key={key}>
          {!calls[0]?.recording && (
            <h3 className='sticky top-0 z-10 border-b border-border bg-background text-sm'>
              <span className='flex items-center gap-2 bg-muted/40 px-4 py-2.5'>
                {agent && <AgentAvatar agentId={agent.agentId} />}
                <span className='truncate font-medium text-foreground'>
                  {agent ? agentName(agent) : 'No longer on this desk'}
                </span>
                <span className='ml-auto shrink-0 font-normal tabular-nums text-muted-foreground'>
                  {pluralize(calls.length, 'call')}
                </span>
              </span>
            </h3>
          )}
          <ul className='divide-y divide-border'>
            {calls.map(call => (
              <li key={call.id}>
                {call.call || call.recording ? (
                  <Link
                    id={rowId(call.id)}
                    {...linkTo(call.id)}
                    className={cn(
                      ROW,
                      call.recording
                        ? 'md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_1rem]'
                        : 'md:grid-cols-[9rem_minmax(0,1fr)_auto_1rem]',
                      // Clear of the agent's name, which stays at the top, and of a phone's navigation bar.
                      'scroll-mb-24 scroll-mt-11 outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                      !isMobile && 'hover:bg-accent/50',
                    )}
                    data-track-category={CALL_AUDIT_TRACK}
                    data-track-name='Open_Audited_Call'
                  >
                    <CallRow call={call} rule={rule} />
                  </Link>
                ) : (
                  <div className={ROW}>
                    <CallRow call={call} rule={rule} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
};
