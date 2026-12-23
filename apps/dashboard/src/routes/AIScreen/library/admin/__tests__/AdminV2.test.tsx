import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the panel has no React of its own in scope
vi.stubGlobal('React', React);

const access = vi.hoisted(() => ({ isAgentAdmin: true, isOrgAdmin: false }));
vi.mock('@/hooks/useClawAdminAccess', () => ({
  useClawAdminAccessQuery: () => ({ ...access, hasSearchEvalAccess: false, isLoading: false }),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'person-1', workspaceId: 'ws-1' } }),
}));
vi.mock('@/hooks/useCachedQuery', () => ({ useCachedQuery: () => [undefined] }));
vi.mock('@/zero/queries', () => ({ queries: { getWorkspaceById: () => ({}) } }));
vi.mock('@/services/claw/clawAuthAgentsService', () => ({
  listClawAuthAgents: () => Promise.resolve([]),
}));
vi.mock('@/services/claw/clawAdminService', () => ({
  listMcpPublishRequests: () => Promise.resolve([]),
  listPendingRequests: () => Promise.resolve([]),
  listWorkflowGlobalRequests: () => Promise.resolve([]),
}));
vi.mock('@/services/Apps/appsService', () => ({
  appsService: { getOrgNames: () => Promise.resolve({}) },
}));
vi.mock('@xyne/icons', () => ({ BuildingApartmentTwo: () => null }));
const { passThrough } = vi.hoisted(() => ({
  passThrough: ({ children }: { children?: ReactNode }): ReactNode => children ?? null,
}));
vi.mock('@/components/ui/Select', () => ({
  Select: passThrough,
  SelectContent: passThrough,
  SelectItem: passThrough,
  SelectTrigger: passThrough,
  SelectValue: passThrough,
}));
// the tab strip as names, the open one marked
vi.mock('@/components/ui/Tabs', () => ({
  Tabs: ({ items, activeId }: { items: { id: string; label: string }[]; activeId: string }) => (
    <nav>
      {items.map(item => (
        <b key={item.id} data-open={item.id === activeId ? 'yes' : undefined}>
          {item.label}
        </b>
      ))}
    </nav>
  ),
}));
vi.mock('../AgentsTab', () => ({ AgentsTab: () => <i>agents tab</i> }));
vi.mock('../AuditTab', () => ({ AuditTab: () => null }));
vi.mock('../GlobalMcpTab', () => ({ GlobalMcpTab: () => null }));
vi.mock('../RequestsTab', () => ({ RequestsTab: () => null }));
vi.mock('../ScheduledTab', () => ({ ScheduledTab: () => null }));
vi.mock('../UsageTab', () => ({ UsageTab: () => null }));
vi.mock('../PeopleTab', () => ({ PeopleTab: () => null }));
vi.mock('../hooks/useAgentRegistration', () => ({
  useAgentRegistration: () => ({ fileInputProps: { ref: () => {}, onChange: () => {} } }),
}));
vi.mock('../../../environments/EnvironmentsView', () => ({
  EnvironmentsView: () => <i>sandbox environments</i>,
}));

import AdminV2 from '../AdminV2';

function panel(url: string): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[url]}>
        <AdminV2 />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the Admin Panel Sandbox tab', () => {
  it('is an org admin’s: the tab and the sandbox page are there', () => {
    Object.assign(access, { isAgentAdmin: true, isOrgAdmin: true });
    const page = panel('/ws-1/ai/admin?tab=sandbox');
    expect(page).toContain('<b data-open="yes">Sandbox</b>');
    expect(page).toContain('sandbox environments');
  });

  it('is not shown to an agent admin, not even by its address; the other tabs are', () => {
    Object.assign(access, { isAgentAdmin: true, isOrgAdmin: false });
    const page = panel('/ws-1/ai/admin?tab=sandbox');
    expect(page).not.toContain('Sandbox</b>');
    expect(page).not.toContain('sandbox environments');
    for (const tab of ['Agents', 'Requests', 'Audit', 'Usage', 'Scheduled']) {
      expect(page).toContain(`${tab}</b>`);
    }
    expect(panel('/ws-1/ai/admin?tab=agents')).toContain('agents tab');
  });
});
