import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { useSearchParams } from 'react-router-dom';
import { Tabs } from '../../components/ui/Tabs';
import { listDlpAccessRequests } from '../../services/dlpService';
import { AuditTab } from './AuditTab';
import { tabFromQuery, type DataProtectionTab } from './DataProtectionScreen.utils';
import { GrantsTab } from './GrantsTab';
import { ACCESS_REQUESTS_QUERY_KEY, RequestsTab } from './RequestsTab';
import { StatusTab } from './StatusTab';

type TabId = DataProtectionTab;

/**
 * Data protection for workspace admins: who may see hidden personal values (PAN, Aadhaar,
 * phone, email, UPI ID), every attempt to see one, and how far scanning has got.
 */
const DataProtectionScreen = (): ReactElement => {
  // `?tab=requests` (the link in an admin's "access request" notification) opens that tab, also
  // when the page is already open: the tab follows the address every time it changes.
  const [searchParams] = useSearchParams();
  const linked = tabFromQuery(searchParams.get('tab'));
  const [tab, setTab] = useState<TabId>(linked ?? 'access');
  useEffect(() => {
    if (linked) {
      setTab(linked);
    }
  }, [linked]);
  // Only the count is needed here; it refreshes with the Requests tab's own lists.
  const { data: pendingCount } = useQuery({
    queryKey: [...ACCESS_REQUESTS_QUERY_KEY, 'pending-count'],
    queryFn: async () =>
      (await listDlpAccessRequests({ status: 'PENDING', limit: 1 })).pendingCount,
    // New requests come from other people: the count on the tab is checked again every half
    // minute, so an admin with the page open sees one arrive.
    refetchInterval: 30_000,
  });
  // Everything on this page is read through the API, not synced: Refresh reads the open tab and
  // the count again. Every query of the page has a key that starts with `dlp`.
  const queryClient = useQueryClient();
  const refreshing = useIsFetching({ queryKey: ['dlp'] }) > 0;
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['dlp'] });
  };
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
      <header className='flex items-start justify-between gap-4'>
        <div>
          <h1 className='text-lg font-semibold text-foreground'>Data protection</h1>
          <p className='mt-1 text-sm text-muted-foreground'>
            Personal values in messages, tickets and emails are hidden. Decide who may see them and
            review every time someone did.
          </p>
        </div>
        <Button
          variant='outline'
          size='sm'
          onClick={refresh}
          disabled={refreshing}
          data-testid='data-protection-refresh'
          data-track-category='DataProtection'
          data-track-name='Refresh'
        >
          <RefreshCw
            className={`mr-1.5 size-3.5 ${refreshing ? 'animate-spin' : ''}`}
            aria-hidden
          />
          Refresh
        </Button>
      </header>
      <Tabs
        items={tabs}
        activeId={tab}
        onSelect={(id): void => {
          setTab(id as TabId);
          // Opening a tab shows what is true now, not what was read when it was last open.
          refresh();
        }}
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
