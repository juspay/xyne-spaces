import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Tabs, type TabItem } from '@/components/ui/Tabs';
import { CALL_AUDIT_TRACK } from './callAudit.utils';

type TabKey = 'new' | 'results';

const TABS: readonly (TabItem & { id: TabKey; path: string })[] = [
  { id: 'new', label: 'New audit', path: '/call-audit' },
  { id: 'results', label: 'Results', path: '/call-audit/results' },
];

/** The page's title and its tabs. The picks stay in the URL, so going to the other tab and back keeps them. */
export const CallAuditHeader = ({ active }: { active: TabKey }): ReactElement => {
  const navigate = useNavigate();
  const { search } = useLocation();

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-col gap-1'>
        <h1 className='text-2xl font-semibold leading-tight tracking-tight text-foreground'>
          Call Audit
        </h1>
        <p className='text-sm text-muted-foreground'>Check recorded calls against a rule book</p>
      </div>
      <Tabs
        items={TABS}
        activeId={active}
        onSelect={id => {
          const tab = TABS.find(one => one.id === id);
          if (tab && tab.id !== active) void navigate(`${tab.path}${search}`);
        }}
        trackCategory={CALL_AUDIT_TRACK}
        trackPrefix='Tab'
      />
    </div>
  );
};
