import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Tabs } from '../../components/ui/Tabs';
import { listDlpAccessRequests } from '../../services/dlpService';
import { AuditTab } from './AuditTab';
import { GrantsTab } from './GrantsTab';
import { ACCESS_REQUESTS_QUERY_KEY, RequestsTab } from './RequestsTab';
import { StatusTab } from './StatusTab';

type TabId = 'access' | 'requests' | 'log' | 'status';

/**
 * Data protection for workspace admins: who may see hidden personal values (PAN, Aadhaar,
 * phone, email, UPI ID), every attempt to see one, and how far scanning has got.
 */
const DataProtectionScreen = (): ReactElement => {
  // `?tab=requests` (the link in an admin's "access request" notification) opens that tab.
  const [searchParams] = useSearchParams();
  const linked = searchParams.get('tab');
  const [tab, setTab] = useState<TabId>(
    linked === 'requests' || linked === 'log' || linked === 'status' ? linked : 'access',
  );
  // Only the count is needed here; it refreshes with the Requests tab's own lists.
  const { data: pendingCount } = useQuery({
    queryKey: [...ACCESS_REQUESTS_QUERY_KEY, 'pending-count'],
    queryFn: async () =>
      (await listDlpAccessRequests({ status: 'PENDING', limit: 1 })).pendingCount,
  });
  const tabs = useMemo(
    () => [
      { id: 'access', label: 'Reveal access' },
      { id: 'requests', label: pendingCount ? `Requests (${pendingCount})` : 'Requests' },
      { id: 'log', label: 'Reveal log' },
      { id: 'status', label: 'Status' },
    ],
    [pendingCount],
  );
  return (
    <div
      data-testid='data-protection-page'
      data-component='DataProtectionScreen'
      className='flex flex-col gap-4'
    >
      <header>
        <h1 className='text-lg font-semibold text-foreground'>Data protection</h1>
        <p className='mt-1 text-sm text-muted-foreground'>
          Personal values in messages, tickets and emails are hidden. Decide who may see them and
          review every time someone did.
        </p>
      </header>
      <Tabs
        items={tabs}
        activeId={tab}
        onSelect={(id): void => setTab(id as TabId)}
        idPrefix='data-protection'
      />
      {tab === 'access' && <GrantsTab />}
      {tab === 'requests' && <RequestsTab />}
      {tab === 'log' && <AuditTab />}
      {tab === 'status' && <StatusTab />}
    </div>
  );
};

export default DataProtectionScreen;
