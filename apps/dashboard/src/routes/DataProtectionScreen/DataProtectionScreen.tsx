import { useState } from 'react';
import type { ReactElement } from 'react';
import { Tabs } from '../../components/ui/Tabs';
import { AuditTab } from './AuditTab';
import { GrantsTab } from './GrantsTab';
import { StatusTab } from './StatusTab';

const TABS = [
  { id: 'access', label: 'Reveal access' },
  { id: 'log', label: 'Reveal log' },
  { id: 'status', label: 'Status' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/**
 * Data protection for workspace admins: who may see hidden personal values (PAN, Aadhaar,
 * phone, email, UPI ID), every attempt to see one, and how far scanning has got.
 */
const DataProtectionScreen = (): ReactElement => {
  const [tab, setTab] = useState<TabId>('access');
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
        items={TABS}
        activeId={tab}
        onSelect={(id): void => setTab(id as TabId)}
        idPrefix='data-protection'
      />
      {tab === 'access' && <GrantsTab />}
      {tab === 'log' && <AuditTab />}
      {tab === 'status' && <StatusTab />}
    </div>
  );
};

export default DataProtectionScreen;
