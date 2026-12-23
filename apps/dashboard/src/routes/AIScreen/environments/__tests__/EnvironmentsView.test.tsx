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
vi.mock('@/hooks/useIsAgentAdmin', () => ({
  useClawUserId: () => 'person-1',
  useIsAgentAdmin: () => ({ data: true }),
}));
vi.mock('@/services/claw/clawRequest', () => ({ clawErrorText: () => 'could not load it' }));
// the service itself, so that the branches drawn are worded by the same code as the approval screen's
vi.mock('@/services/claw/sandboxEnvironmentRequestsService', async () => {
  vi.doMock('../../../../services/claw/clawRequest', () => ({
    CLAW_API_BASE: '/claw',
    ClawApiError: class extends Error {},
    clawErrorText: () => '',
    clawApiRequest: () => Promise.reject(new Error('TEST ONLY: no call here')),
  }));
  vi.doMock('../../../../services/claw/clawDevice', () => ({}));
  vi.doMock('../../../../services/claw/gitOrgTokenKey', () => ({ GIT_ORG_TOKEN_KEY: null }));
  return import('../../../../services/claw/sandboxEnvironmentRequestsService');
});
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

import { EnvironmentsView, RepoAccessCard, showsRepoAccess } from '../EnvironmentsView';
import { sandboxProfileAccessKey } from '../../library/admin/hooks/adminQueryKeys';

/** The page's text, each tag from `<` to `>` left out (React writes every `<` and `>` of text as an entity). */
const withoutTags = (page: string): string => {
  let text = '';
  let inTag = false;
  for (const char of page) {
    if (char === '<') inTag = true;
    else if (char === '>' && inTag) inTag = false;
    else if (!inTag) text += char;
  }
  return text;
};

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

describe("what each repository's sandboxes may do", () => {
  it('is shown in the Admin Panel to an org admin, for a profile that is not built in; never in an SDLC hub', () => {
    expect(showsRepoAccess(true, true, { builtIn: false })).toBe(true);
    expect(showsRepoAccess(true, true, { builtIn: true })).toBe(false);
    expect(showsRepoAccess(true, false, { builtIn: false })).toBe(false);
    expect(showsRepoAccess(false, true, { builtIn: false })).toBe(false);
  });

  it("draws each repository's access, and a read and write one's branches or claw/* when none are named", () => {
    const client = new QueryClient();
    client.setQueryData(sandboxProfileAccessKey('acme-web'), {
      repos: [
        {
          repo: 'github.com/acme/web',
          url: '',
          branch: 'main',
          folder: 'web',
          access: 'rw',
          push: ['dev', 'fix/*'],
          from: 'changed',
        },
        {
          repo: 'github.com/acme/docs',
          url: '',
          branch: 'main',
          folder: 'docs',
          access: 'rw',
          from: 'approved',
        },
        {
          repo: 'github.com/acme/lib',
          url: '',
          branch: 'main',
          folder: 'lib',
          access: 'r',
          from: 'approved',
        },
      ],
    });
    const page = withoutTags(
      renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <RepoAccessCard profileKey='acme-web' />
        </QueryClientProvider>,
      ),
    );
    expect(page).toContain('Repository access');
    expect(page).toContain(
      'github.com/acme/web · Read and writeBranches its sandboxes may push: dev, fix/*',
    );
    expect(page).toContain(
      'github.com/acme/docs · Read and writeBranches its sandboxes may push: claw/* (default)',
    );
    expect(page).toContain('github.com/acme/lib · Read only');
    expect(page).not.toContain('github.com/acme/lib · Read onlyBranches');
    expect(page).toContain('never lets a sandbox push main, master, a release* branch or a tag');
  });

  it('says so when claw-auth could not read them', () => {
    const client = new QueryClient();
    client.setQueryData(sandboxProfileAccessKey('acme-web'), { repos: null });
    const page = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <RepoAccessCard profileKey='acme-web' />
      </QueryClientProvider>,
    );
    expect(page).toContain('could not be read');
  });
});
