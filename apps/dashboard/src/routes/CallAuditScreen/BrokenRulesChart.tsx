import { useState, type ReactElement } from 'react';
import { Tabs } from '@/components/ui/Tabs';
import type { AuditedCallSummary } from '@/services/clients/callAuditApi';
import { cn } from '@/utils/classNames';
import { AgentAvatar } from './AgentPicker';
import {
  countBrokenRules,
  groupByAgent,
  showAgent,
  shownAgent,
  showRule,
  splitCalls,
} from './auditResults.utils';
import { BarList } from './BarList';
import { CALL_AUDIT_TRACK, pluralize } from './callAudit.utils';
import { useCallAgentName } from './useAgentName';

const BY = [
  { id: 'rules', label: 'Rules' },
  { id: 'agents', label: 'Agents' },
] as const;

interface BrokenRulesChartProps {
  calls: AuditedCallSummary[];
  /** More may still be found. */
  isRunning: boolean;
  /** Which calls are listed. */
  show: string;
  onShow: (show: string) => void;
}

/** Which rules were broken in the most calls, or whose calls they were. */
export const BrokenRulesChart = ({
  calls,
  isRunning,
  show,
  onShow,
}: BrokenRulesChartProps): ReactElement | null => {
  const agentName = useCallAgentName();
  const [by, setBy] = useState<string>(shownAgent(show) === null ? 'rules' : 'agents');

  const { broken, clean } = splitCalls(calls);
  const rules = countBrokenRules(calls).map(({ ruleName, count }) => ({
    shows: showRule(ruleName),
    name: ruleName,
    count,
    total: broken + clean,
    unit: count === 1 ? 'call' : 'calls',
  }));
  const agents = groupByAgent(calls)
    .flatMap(({ key, agent, calls: own }) => {
      const split = splitCalls(own);
      const total = split.broken + split.clean;
      if (!agent || total === 0) return [];
      const name = (
        <>
          <AgentAvatar agentId={agent.agentId} />
          <span className='truncate'>{agentName(agent)}</span>
        </>
      );
      const unit = `of ${pluralize(total, 'call')}`;
      return { shows: showAgent(key), name, count: split.broken, total, unit };
    })
    .sort((a, b) => b.count / b.total - a.count / a.total);

  if (rules.length === 0 && !isRunning) return null;
  return (
    <section className='flex flex-col gap-1.5'>
      <div className='flex min-h-8 items-center justify-between gap-3'>
        <h2 className='text-sm font-medium text-foreground'>
          {by === 'rules' ? 'Most broken rules' : 'Broken rules by agent'}
        </h2>
        {agents.length > 1 && (
          <Tabs
            items={BY}
            activeId={by}
            onSelect={setBy}
            trackCategory={CALL_AUDIT_TRACK}
            trackPrefix='Chart_Of'
          />
        )}
      </div>
      <div
        className={cn(
          'flex flex-col rounded-lg border border-border py-2',
          // Room for the first bars, so that the calls below stay where they are while more is found.
          isRunning && 'min-h-39.5',
        )}
      >
        {rules.length > 0 ? (
          <BarList
            key={by}
            bars={by === 'rules' ? rules : agents}
            noun={by}
            show={show}
            onShow={onShow}
          />
        ) : (
          <p className='m-auto text-sm text-muted-foreground'>No broken rules so far</p>
        )}
      </div>
    </section>
  );
};
