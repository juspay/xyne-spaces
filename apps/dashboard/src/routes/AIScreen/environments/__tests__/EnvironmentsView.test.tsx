import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the view has no React of its own in scope
vi.stubGlobal('React', React);

const { access, passThrough, nothing } = vi.hoisted(() => ({
  access: { isAgentAdmin: true, isOrgAdmin: true },
  passThrough: ({ children }: { children?: ReactNode }): ReactNode => children ?? null,
  nothing: (): null => null,
}));
vi.mock('@xyne/shared', () => ({ ChannelType: { SDLC: 'SDLC' } }));
vi.mock('@/components/ui/Button', () => ({ Button: passThrough }));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: passThrough,
  DropdownMenuContent: passThrough,
  DropdownMenuItem: passThrough,
  DropdownMenuLabel: passThrough,
  DropdownMenuTrigger: passThrough,
}));
vi.mock('@/components/ui/Input', () => ({ default: nothing }));
vi.mock('@/components/ui/Resizable/Resizable', () => ({
  Panel: passThrough,
  ResizableGroup: passThrough,
  Separator: nothing,
}));
vi.mock('@/components/ui/Tabs', () => ({ Tabs: nothing }));
vi.mock('@/components/ui/Tooltip/Tooltip', () => ({ Tooltip: passThrough }));
vi.mock('@/components/ui/Switch', () => ({ Switch: nothing }));
vi.mock('@/services/clients/apiClient', () => ({
  apiInstance: { get: () => Promise.reject(new Error('TEST ONLY: no call here')) },
}));
vi.mock('@/hooks/useChannels', () => ({ useAllVisibleChannels: () => [] }));
vi.mock('@/utils/classNames', () => ({ cn: (...names: unknown[]) => names.join(' ') }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'person-1' } }) }));
vi.mock('@/hooks/useClawAdminAccess', () => ({
  useClawAdminAccessQuery: () => ({ ...access, hasSearchEvalAccess: false, isLoading: false }),
}));
vi.mock('@/hooks/useIsAgentAdmin', () => ({ useIsAgentAdmin: () => ({ data: true }) }));
vi.mock('../ProviderIcon', () => ({ ProviderIcon: nothing }));
vi.mock('../SandboxEnvironmentRequestsPanel', () => ({
  SandboxEnvironmentRequestsPanel: () => <i>environment requests</i>,
}));
vi.mock('../useSandboxProfiles', () => ({
  profileSwitchErrorText: () => '',
  useSandboxProfiles: () => ({ data: { profiles: [], canCreateRepoIds: [] } }),
  useSetSandboxProfileEnabled: () => ({ isPending: false }),
}));
vi.mock('../../library/shared/components/LibraryFilterMenu', () => ({
  LibraryFilterMenu: nothing,
}));

import { EnvironmentsView } from '../EnvironmentsView';

function drawn(view: ReactNode): string {
  const client = new QueryClient();
  client.setQueryData(['sdlc-environments', null], []);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ws-1/somewhere']}>
        <Routes>
          <Route path='/:workspaceId/*' element={view} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('the environment requests panel', () => {
  it('is in the Admin Panel’s Sandbox tab, for an org admin', () => {
    Object.assign(access, { isOrgAdmin: true });
    expect(drawn(<EnvironmentsView inAdmin />)).toContain('environment requests');
  });

  it('is not in an SDLC hub’s Environments tab, not even for an org admin', () => {
    Object.assign(access, { isOrgAdmin: true });
    const hub = drawn(<EnvironmentsView channelId='hub-1' />);
    expect(hub).toContain('Environments');
    expect(hub).not.toContain('environment requests');
  });

  it('is not shown to anyone but an org admin', () => {
    Object.assign(access, { isOrgAdmin: false });
    expect(drawn(<EnvironmentsView inAdmin />)).not.toContain('environment requests');
  });
});
