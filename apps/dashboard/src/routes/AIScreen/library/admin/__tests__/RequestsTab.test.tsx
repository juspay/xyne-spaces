import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the tab has no React of its own in scope
vi.stubGlobal('React', React);

const { access, passThrough, nothing } = vi.hoisted(() => ({
  access: { isAgentAdmin: true, isOrgAdmin: false },
  passThrough: ({ children }: { children?: ReactNode }): ReactNode => children ?? null,
  nothing: (): null => null,
}));
vi.mock('@/hooks/useClawAdminAccess', () => ({
  useClawAdminAccessQuery: () => ({ ...access, hasSearchEvalAccess: false, isLoading: false }),
}));
vi.mock('@xyne/icons', () => ({
  Bot: nothing,
  CheckTickCircle: nothing,
  Eye02On: nothing,
  FilterFunnel: nothing,
  GitBranch: nothing,
  LayerTwo: nothing,
  MultipleCrossCancelCircle: nothing,
  PluginAddonDefault: nothing,
}));
vi.mock('lucide-react', () => ({ Box: nothing }));
vi.mock('@/utils/classNames', () => ({ cn: (...names: unknown[]) => names.join(' ') }));
vi.mock('@/components/ui/Badge', () => ({ Badge: passThrough }));
vi.mock('@/components/ui/Button', () => ({ Button: passThrough }));
vi.mock('@/components/ui/Input', () => ({ Input: nothing }));
vi.mock('@/components/ui/Tooltip', () => ({ default: passThrough }));
vi.mock('@/components/ui/Skeleton', () => ({ Skeleton: () => <i>loading</i> }));
vi.mock('@/services/claw/clawRequest', () => ({ clawErrorText: () => '' }));
vi.mock('@/services/claw/clawAdminService', () => ({
  approveAgentRequest: nothing,
  approveServerPublish: nothing,
  approveWorkflowGlobalRequest: nothing,
  listMcpPublishRequests: () => Promise.resolve([]),
  listPendingRequests: () => Promise.resolve([]),
  listWorkflowGlobalRequests: () => Promise.resolve([]),
  rejectAgentRequest: nothing,
  rejectServerPublish: nothing,
  rejectWorkflowGlobalRequest: nothing,
}));
vi.mock('@/services/claw/sandboxEnvironmentRequestsService', () => ({
  approveSandboxEnvironmentRequest: nothing,
  listSandboxEnvironmentRequests: () => Promise.resolve([]),
  OWN_SANDBOX_REQUEST_TEXT: 'yours',
  sandboxAdminActionErrorText: () => '',
  personLabel: (person: { name: string }) => person.name,
  rejectSandboxEnvironmentRequest: nothing,
}));
vi.mock('@/services/claw/clawAuthAgentsService', () => ({ getClawAgentDetail: nothing }));
vi.mock('@/hooks/useClawAgentDetail', () => ({ clawAgentDetailKey: () => ['agent'] }));
vi.mock('../components/AdminTable', () => ({ OrgBadge: nothing }));
// the type filter as its choices
vi.mock('../components/FilterSelect', () => ({
  FilterSelect: ({ options }: { options: { value: string; label: string }[] }) => (
    <ul>
      {options.map(option => (
        <li key={option.value}>choice: {option.label}</li>
      ))}
    </ul>
  ),
}));
vi.mock('../components/RegistrationFlowDialog', () => ({ RegistrationFlowDialog: nothing }));
vi.mock('../../../environments/useSandboxProfiles', () => ({ SANDBOX_PROFILES_KEY: ['profiles'] }));
vi.mock('../components/SandboxRequestDetail', () => ({ SandboxRequestDetail: nothing }));
vi.mock('../../shared/primitives/PersonPill', () => ({
  PersonPill: ({ name }: { name: string }) => <span>{name}</span>,
}));
// the toolbar drawn in place: the server renderer has no portals
vi.mock('../components/AdminToolbarSlot', () => ({ AdminToolbarPortal: passThrough }));
vi.mock('../components/AdminSearchField', () => ({ AdminSearchField: nothing }));
vi.mock('../components/HighlightMatch', () => ({
  HighlightMatch: ({ text }: { text: string }) => <>{text}</>,
}));

import { RequestsTab } from '../RequestsTab';
import {
  mcpPublishKey,
  pendingRequestsKey,
  sandboxEnvironmentRequestsKey,
  workflowRequestsKey,
} from '../hooks/adminQueryKeys';
import type { AgentRegistration } from '../hooks/useAgentRegistration';

const CREATED = '2026-01-02T03:04:05.000Z';

/** The Requests tab with one workflow request, and a sandbox request already in the cache. */
function tab(): string {
  const client = new QueryClient();
  client.setQueryData(pendingRequestsKey('org'), []);
  client.setQueryData(mcpPublishKey(), []);
  client.setQueryData(workflowRequestsKey('org'), [
    {
      id: 'wf-1',
      workflowId: 'wf-1',
      workflow: { name: 'nightly-report', description: null },
      requestedByUserId: 'person-2',
      requestedByUser: { name: 'Bea Example', email: null },
      createdAt: CREATED,
      orgId: null,
    },
  ]);
  client.setQueryData(sandboxEnvironmentRequestsKey('pending'), [
    {
      id: 'req-1',
      kind: 'environment',
      name: 'acme-web',
      status: 'pending',
      requestedBy: { id: 'person-3', name: 'Asha Example', email: null },
      requestedByYou: false,
      createdAt: CREATED,
      fields: { repos: [{ url: 'https://github.example/acme/web.git' }] },
    },
  ]);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ws-1/ai/admin?tab=requests']}>
        <RequestsTab
          userId='person-1'
          scope='org'
          orgId={null}
          orgNamesById={{}}
          showOrgLabels={false}
          registration={{} as AgentRegistration}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('sandbox environment requests in the Requests tab', () => {
  it('are an org admin’s: the request and its type filter are shown', () => {
    Object.assign(access, { isAgentAdmin: true, isOrgAdmin: true });
    const page = tab();
    expect(page).toContain('acme-web');
    expect(page).toContain('choice: Sandbox environment');
    expect(page).toContain('nightly-report');
  });

  it('are not shown to an agent admin, not even from the cache; other requests are', () => {
    Object.assign(access, { isAgentAdmin: true, isOrgAdmin: false });
    const page = tab();
    expect(page).not.toContain('acme-web');
    expect(page).not.toContain('Sandbox environment');
    expect(page).toContain('nightly-report');
    expect(page).toContain('choice: Workflow');
  });
});
