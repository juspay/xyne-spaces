import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { Children, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the pages have no React of their own in scope
vi.stubGlobal('React', React);

const { clicks, navigate, signedIn, offered, passThrough, nothing, offDisk, newRepo } = vi.hoisted(() => ({
  /** The first repository row of the request form (the service's NEW_SANDBOX_REPO). */
  newRepo: {} as Record<string, unknown>,
  /** Each button's click, by its words. */
  clicks: new Map<string, (() => void) | undefined>(),
  navigate: vi.fn(),
  signedIn: { userId: 'person-1' as string | undefined },
  /** What useSandboxWorkspaces gives the request form. */
  offered: {
    workspaces: undefined as Array<{ id: string; name: string }> | undefined,
    error: null as unknown,
    retry: vi.fn(),
  },
  passThrough: ({ children }: { children?: ReactNode }): ReactNode => children ?? null,
  nothing: (): null => null,
  /** What useSandboxOrgs says of every repository row: off the disk, and why. */
  offDisk: { warning: undefined as string | undefined },
}));
const wordsOf = (children: ReactNode): string =>
  Children.toArray(children)
    .map(child =>
      typeof child === 'string'
        ? child
        : isValidElement<{ children?: ReactNode }>(child)
          ? wordsOf(child.props.children)
          : '',
    )
    .join('')
    .trim();
vi.mock('react-router-dom', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));
vi.mock('@/components/ui/Button', () => ({
  Button: ({
    children,
    onClick,
    disabled,
  }: {
    children?: ReactNode;
    onClick?: () => void;
    disabled?: boolean;
  }) => {
    clicks.set(wordsOf(children), onClick);
    return <button disabled={disabled}>{children}</button>;
  },
  buttonVariants: () => '',
}));
vi.mock('@/components/ui/Badge', () => ({ Badge: passThrough }));
vi.mock('@/components/ui/Input', () => ({ default: nothing }));
vi.mock('@/components/ui/Switch', () => ({ Switch: nothing }));
// each drop-down drawn with what it holds: the value chosen, its trigger's id and each option's value
vi.mock('@/components/ui/Select', () => ({
  Select: ({ value, children }: { value?: string; children?: ReactNode }) => (
    <span data-chosen={value}>{children}</span>
  ),
  SelectContent: passThrough,
  SelectItem: ({ value, children }: { value: string; children?: ReactNode }) => (
    <span data-option={value}>{children}</span>
  ),
  SelectTrigger: ({ id, children }: { id?: string; children?: ReactNode }) => (
    <span data-trigger={id}>{children}</span>
  ),
  SelectValue: ({ placeholder }: { placeholder?: string }) => placeholder ?? null,
}));
vi.mock('@/components/ui/TagChipInput/TagChipInput', () => ({ TagChipInput: nothing }));
vi.mock('@/components/ui/Textarea', () => ({ default: nothing }));
vi.mock('@/hooks/useIsAgentAdmin', () => ({ useClawUserId: () => signedIn.userId }));
vi.mock('@/services/claw/clawRequest', () => ({ clawErrorText: () => 'could not load it' }));
vi.mock('@/services/claw/sandboxEnvironmentRequestsService', () => ({
  CHECK_REPOSITORIES_TEXT: 'check first',
  downloadSandboxEnvironmentFiles: nothing,
  getSandboxEnvironmentOptions: nothing,
  getSandboxProfileToEdit: nothing,
  listSandboxEnvironmentRequests: nothing,
  NEW_SANDBOX_REPO: newRepo,
  PUSH_BRANCHES_HINT: 'Read and write only. Empty: claw/* only.',
  personLabel: () => '',
  // as the service makes it: each repository with the access and branches its sandboxes get now
  repoAccessForm: (repos: Array<{ repo: string; access: string | null; push?: string[] }> | null) =>
    Object.fromEntries(
      (repos ?? []).flatMap(({ repo, access, push }) =>
        access ? [[repo, { access, push: push ?? [] }]] : [],
      ),
    ),
  sentPush: () => ({}),
  SANDBOX_REPO_ACCESS_OPTIONS: [],
  sandboxAdminActionErrorText: () => '',
  sandboxOrgTokenProblem: () => null,
  sandboxProfileChanges: () => [],
  submitSandboxEnvironmentRequest: nothing,
  submitSandboxProfileEdit: nothing,
}));
vi.mock('@/utils/classNames', () => ({ cn: (...names: unknown[]) => names.join(' ') }));
vi.mock('../useSandboxWorkspaces', () => ({ useSandboxWorkspaces: () => offered }));
vi.mock('../SandboxOrgTokens', () => ({
  CHECK_REPOSITORIES_ID: 'check-repositories',
  CopyForGatewayButton: nothing,
  OrgTokenFields: nothing,
  orgTokenFieldId: () => '',
  SandboxOrgTokensPanel: nothing,
  // a form with no repository typed: no git org to ask about
  useSandboxOrgs: () => ({
    orgs: [],
    refusalOf: () => undefined,
    warningOf: () => offDisk.warning,
    checked: null,
    needsCheck: false,
    check: nothing,
    isPending: false,
    error: null,
  }),
}));

import {
  sandboxEnvironmentOptionsKey,
  sandboxEnvironmentRequestsKey,
  sandboxProfileToEditKey,
} from '../../library/admin/hooks/adminQueryKeys';
import { SandboxEnvironmentRequestPage } from '../SandboxEnvironmentRequestForm';
import { SandboxEnvironmentRequestsPanel } from '../SandboxEnvironmentRequestsPanel';
import { SandboxProfileFormPage } from '../SandboxProfileForm';

function drawnAt(url: string, path: string, page: ReactNode, client: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path={path} element={page} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  clicks.clear();
  navigate.mockReset();
  signedIn.userId = 'person-1';
  offered.workspaces = [{ id: 'ws-1', name: 'Acme web team' }];
  offered.error = null;
  offered.retry.mockReset();
});

/** The lists the request form is drawn with. */
const LISTS = {
  images: { golden: { label: 'Golden' } },
  diskSizes: ['60Gi'],
  resourceSizes: {},
  warmCount: { min: 0, max: 3 },
};

/** The request form, opened in workspace `workspaceId`. */
function requestForm(workspaceId = 'ws-1'): string {
  const client = new QueryClient();
  client.setQueryData(sandboxEnvironmentOptionsKey(), {
    canGenerate: true,
    listProblems: [],
    clusterProblems: [],
    lists: LISTS,
  });
  return drawnAt(
    `/${workspaceId}/ai/admin/sandbox/request/new`,
    '/:workspaceId/ai/admin/sandbox/request/new',
    <SandboxEnvironmentRequestPage />,
    client,
  );
}

/** What a person reads: the page without its tags. */
const textOf = (page: string): string => page.replace(/<[^>]*>/g, ' ');

/** The workspace drop-down: the value it has chosen, and its options as value=words. */
function workspaceChoice(page: string): { chosen: string | undefined; options: string[] } {
  const at = page.indexOf('data-trigger="env-request-workspace"');
  if (at < 0) return { chosen: undefined, options: [] };
  const start = page.lastIndexOf('<span data-chosen', at);
  const chosen = /^<span data-chosen="([^"]*)"/.exec(page.slice(start))?.[1] ?? '';
  const end = page.indexOf('data-trigger=', at + 1);
  const options = [
    ...page.slice(at, end < 0 ? undefined : end).matchAll(/data-option="([^"]*)">([^<]*)</g),
  ].map(([, value, words]) => `${value}=${words}`);
  return { chosen, options };
}

describe('Request environment', () => {
  it('opens the request form inside the Admin Panel', () => {
    const client = new QueryClient();
    client.setQueryData(sandboxEnvironmentRequestsKey('all'), []);
    client.setQueryData(sandboxEnvironmentOptionsKey(), {
      canGenerate: true,
      listProblems: [],
      clusterProblems: [],
    });
    const page = drawnAt(
      '/ws-1/ai/admin?tab=sandbox',
      '/:workspaceId/ai/admin',
      <SandboxEnvironmentRequestsPanel />,
      client,
    );
    expect(page).toContain('Request environment');
    clicks.get('Request environment')?.();
    expect(navigate).toHaveBeenCalledWith('/ws-1/ai/admin/sandbox/request/new');
  });
});

describe('the profile edit page', () => {
  it('goes back to the Admin Panel’s Sandbox tab, whatever page the address names', () => {
    const client = new QueryClient();
    // read before anyone is known: the page shows the error, with its way back
    signedIn.userId = undefined;
    client
      .getQueryCache()
      .build(client, { queryKey: sandboxProfileToEditKey('acme-web') })
      .setState({ status: 'error', error: new Error('gone') });
    const page = drawnAt(
      `/ws-1/ai/admin/sandbox/profile/acme-web/edit?returnTo=${encodeURIComponent('/ws-1/sdlc/hub-1/environments')}`,
      '/:workspaceId/ai/admin/sandbox/profile/:key/edit',
      <SandboxProfileFormPage />,
      client,
    );
    expect(page).toContain('could not load it');
    clicks.get('Back')?.();
    expect(navigate).toHaveBeenCalledWith('/ws-1/ai/admin?tab=sandbox');
  });
});

describe('the two names of a profile', () => {
  /** A form row's label, as the forms draw it. */
  const label = (text: string): string => `<span class="font-medium">${text}<`;

  it('calls the fixed one "Profile id" and the one people and agents see "Profile name"', () => {
    const client = new QueryClient();
    const request = requestForm();
    expect(request).toContain(label('Profile id'));
    expect(request).toContain(label('Profile name'));
    expect(request).toContain('it cannot be changed later');
    expect(request).not.toContain('Display name');

    client.setQueryData(sandboxProfileToEditKey('acme-web'), {
      key: 'acme-web',
      baseHash: '0'.repeat(64),
      stored: {},
      config: {
        name: 'Acme web',
        description: '',
        defaultBranch: 'main',
        workDir: '/workspace/web',
        steps: [],
      },
      waitingRequestId: null,
    });
    const edit = drawnAt(
      '/ws-1/ai/admin/sandbox/profile/acme-web/edit',
      '/:workspaceId/ai/admin/sandbox/profile/:key/edit',
      <SandboxProfileFormPage />,
      client,
    );
    expect(edit).toContain(label('Profile name'));
    expect(edit).not.toContain(label('Name'));
  });
});

describe('the workspace of a request', () => {
  it('offers only the workspaces it is given, by name, and keeps the id of the one chosen', () => {
    offered.workspaces = [
      { id: 'ws-1', name: 'Acme web team' },
      { id: 'ws-9', name: 'Billing' },
    ];
    const page = requestForm('ws-1');
    // the option's value is the workspace id: what the form keeps for the request and sends
    expect(workspaceChoice(page)).toEqual({
      chosen: 'ws-1',
      options: ['ws-1=Acme web team', 'ws-9=Billing'],
    });
    expect(textOf(page)).toContain('Billing');
    expect(textOf(page)).not.toContain('ws-9');
    expect(page).toContain('where you are an admin or owner are listed');
    expect(page).not.toContain('<button disabled="">Send for review</button>');
  });

  it('chooses none at first when the page is opened in a workspace that is not on the list', () => {
    offered.workspaces = [{ id: 'ws-9', name: 'Billing' }];
    const page = requestForm('ws-1');
    expect(workspaceChoice(page)).toEqual({ chosen: '', options: ['ws-9=Billing'] });
    expect(textOf(page)).toContain('Choose a workspace');
  });

  it('says, under a repository, that the builder leaves it off the disk, as a note that sends the request all the same', () => {
    offered.workspaces = [{ id: 'ws-1', name: 'Acme web team' }];
    offDisk.warning =
      'not put on the disk (it is on Bitbucket). Each sandbox clones it when it starts.';
    try {
      const page = requestForm('ws-1');
      expect(page).toContain('role="status"');
      expect(textOf(page)).toContain(`Repository 1: ${offDisk.warning}`);
      expect(page).not.toContain('role="alert" class="text-sm text-destructive">Repository 1');
      expect(page).not.toContain('<button disabled="">Send for review</button>');
    } finally {
      offDisk.warning = undefined;
    }
  });

  it('says so, and sends nothing, when there is no workspace to ask for', () => {
    offered.workspaces = [];
    const page = requestForm('ws-1');
    expect(workspaceChoice(page).options).toEqual([]);
    expect(textOf(page)).toContain(
      'you are not an admin or owner of any workspace of your organization',
    );
    expect(page).toContain('<button disabled="">Send for review</button>');
  });

  it('waits for the workspaces, and offers to try again when they could not be read', () => {
    offered.workspaces = undefined;
    expect(requestForm()).toContain('Loading the form');
    offered.error = new Error('TEST ONLY: no answer');
    const page = requestForm();
    expect(page).toContain('Could not load the workspaces');
    expect(page).not.toContain('Send for review');
    clicks.get('Try again')?.();
    expect(offered.retry).toHaveBeenCalledTimes(1);
  });
});

describe("a repository's branches to push", () => {
  /** A form row's label, as the forms draw it. */
  const BRANCHES = 'Branches its sandboxes may push';
  const count = (page: string, text: string): number => page.split(text).length - 1;

  it('asks for them in the request form for a read and write repository only, with claw/* when none are named', () => {
    for (const key of Object.keys(newRepo)) delete newRepo[key];
    Object.assign(newRepo, { url: '', branch: 'main', folder: '', access: 'rw', push: ['dev', 'fix/*'] });
    try {
      const page = requestForm();
      expect(count(page, BRANCHES)).toBe(1);
      expect(page).toContain('aria-label="Branches to push, repository 1"');
      expect(textOf(page)).toContain('dev');
      expect(page).toContain('aria-label="Remove fix/*"');
      Object.assign(newRepo, { access: 'r', push: [] });
      expect(count(requestForm(), BRANCHES)).toBe(0);
      Object.assign(newRepo, { access: 'rw', push: [] });
      expect(requestForm()).toContain('placeholder="claw/* (default)"');
    } finally {
      for (const key of Object.keys(newRepo)) delete newRepo[key];
    }
  });

  /** The change form, opened on a profile whose repositories get what `repos` says. */
  function changeForm(repos: unknown): string {
    const client = new QueryClient();
    client.setQueryData(sandboxProfileToEditKey('acme-web'), {
      key: 'acme-web',
      baseHash: '0'.repeat(64),
      stored: {},
      config: {
        name: 'Acme web',
        description: '',
        repoUrl: 'https://github.com/acme/web.git',
        defaultBranch: 'main',
        workDir: '/workspace/web',
        steps: [],
        auxRepos: [{ name: 'lib', url: 'https://github.com/acme/lib.git', defaultBranch: 'main', workDir: '/workspace/lib' }],
      },
      repos,
      waitingRequestId: null,
    });
    return drawnAt(
      '/ws-1/ai/admin/sandbox/profile/acme-web/edit',
      '/:workspaceId/ai/admin/sandbox/profile/:key/edit',
      <SandboxProfileFormPage />,
      client,
    );
  }

  it('offers in the change form a switch of each repository the profile has, and its branches when it is read and write', () => {
    const page = changeForm([
      { repo: 'github.com/acme/web', url: 'https://github.com/acme/web.git', branch: 'main', folder: 'web', access: 'rw', push: ['dev'], from: 'approved' },
      { repo: 'github.com/acme/lib', url: 'https://github.com/acme/lib.git', branch: 'main', folder: 'lib', access: 'r', from: 'approved' },
    ]);
    const chosen = (trigger: string): string | undefined => {
      const at = page.indexOf(`data-trigger="${trigger}"`);
      const start = page.lastIndexOf('<span data-chosen', at);
      return at < 0 ? undefined : /^<span data-chosen="([^"]*)"/.exec(page.slice(start))?.[1];
    };
    expect(chosen('profile-edit-access-github.com/acme/web')).toBe('rw');
    expect(chosen('profile-edit-access-github.com/acme/lib')).toBe('r');
    // the read only one has no list
    expect(count(page, BRANCHES)).toBe(1);
    expect(page).toContain('aria-label="Branches to push, github.com/acme/web"');
    expect(page).toContain('aria-label="Remove dev"');
    expect(textOf(page)).toContain('can be changed: read only or read and write, and the branches they may push');
  });

  it('says so, and offers no switch, when claw-auth could not say what the repositories get', () => {
    const page = changeForm(null);
    expect(page).not.toContain('data-trigger="profile-edit-access-');
    expect(textOf(page)).toContain('The access of these repositories could not be read, so it can&#x27;t be changed');
  });
});
