import { useRef, type ReactElement, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MultipleCrossCancelDefault as Cross } from '@xyne/icons';
import { Button } from '@/components/ui/Button';
import type { AuditResults } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { AuditedCallList } from './AuditedCallList';
import { AuditedCallPage } from './AuditedCallPage';
import {
  ALL_CALLS,
  filterCalls,
  groupByAgent,
  shownAgent,
  shownRule,
  splitCalls,
} from './auditResults.utils';
import { BrokenRulesChart } from './BrokenRulesChart';
import { CALL_AUDIT_TRACK, PAGE_COLUMN, ROOM_FOR_PHONE_NAV } from './callAudit.utils';
import { CallFilters } from './CallFilters';
import { useCallAgentName } from './useAgentName';
import { useOpenCall } from './useOpenCall';

interface AuditedCallsProps extends AuditResults {
  /** What the audit is, above its calls. */
  heading: ReactNode;
}

/** What an audit came to, and its calls. The call that is opened covers them, so Back finds them as they were. */
export const AuditedCalls = ({ audit, calls, heading }: AuditedCallsProps): ReactElement => {
  const [params, setParams] = useSearchParams();
  const agentName = useCallAgentName();
  const openCall = useOpenCall();
  const callsRef = useRef<HTMLDivElement>(null);
  const isRunning = audit.status === 'running';

  const show = params.get('show') ?? ALL_CALLS;
  const groups = groupByAgent(filterCalls(calls, show));
  const rule = shownRule(show);
  const agent = shownAgent(show) === null ? null : groups[0]?.agent;
  // One that is neither a desk call nor an upload has left the desk: there is nothing to open.
  const open = calls.find(
    ({ id, call, recording }) => id === openCall.openId && (call ?? recording),
  );

  const setShow = (shown: string): void =>
    setParams(
      previous => {
        const next = new URLSearchParams(previous);
        if (shown === ALL_CALLS) next.delete('show');
        else next.set('show', shown);
        return next;
      },
      { replace: true },
    );

  return (
    <div className='relative flex min-h-0 flex-1'>
      <div
        className={cn('min-h-0 w-full overflow-y-auto', ROOM_FOR_PHONE_NAV, open && 'invisible')}
      >
        <div className={cn(PAGE_COLUMN, 'gap-5 pb-6 pt-3')}>
          {heading}
          <CallFilters split={splitCalls(calls)} show={show} onShow={setShow} />
          <BrokenRulesChart
            calls={calls}
            isRunning={isRunning}
            show={show}
            onShow={shown => {
              setShow(shown);
              callsRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }}
          />
          <section className='flex flex-col gap-1.5'>
            {/* The margin is room for the first calls: they come into view with it. */}
            <div
              ref={callsRef}
              className='flex min-h-8 scroll-mb-60 items-center justify-between gap-3'
            >
              <h2 className='text-sm font-medium text-foreground'>Calls</h2>
              {(rule ?? agent) && (
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  className='relative h-7 min-w-0 shrink gap-1.5 rounded-full px-2.5 text-xs font-normal after:absolute after:-inset-2'
                  onClick={() => setShow(ALL_CALLS)}
                  title='Show all calls again'
                  data-track-category={CALL_AUDIT_TRACK}
                  data-track-name='Clear_Filter'
                >
                  <span className='truncate'>{rule ?? (agent && agentName(agent))}</span>
                  <Cross className='size-3.5' aria-hidden />
                  <span className='sr-only'>Show all calls again</span>
                </Button>
              )}
            </div>
            {/* Clipped, and not hidden: that would keep the agents' names from staying at the top. */}
            <div className='overflow-clip rounded-lg border border-border'>
              {groups.length > 0 ? (
                <AuditedCallList groups={groups} rule={rule} openCall={openCall} />
              ) : (
                <p className='px-4 py-10 text-center text-sm text-muted-foreground'>
                  No calls here{isRunning && ' so far'}
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
      {open && (
        <AuditedCallPage
          auditId={audit.id}
          call={open}
          listed={groups.flatMap(group => group.calls)}
          openCall={openCall}
        />
      )}
    </div>
  );
};
