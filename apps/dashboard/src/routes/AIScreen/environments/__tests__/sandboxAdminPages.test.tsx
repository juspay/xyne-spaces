import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { Children, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the pages have no React of their own in scope
vi.stubGlobal('React', React);

const {
  clicks,
  navigate,
  signedIn,
  offered,
  passThrough,
  nothing,
  offDisk,
  newRepo,
  sent,
  focused,
} = vi.hoisted(() => ({
  /** Each change the change form sent, as submitSandboxProfileEdit was given it. */
  sent: [] as unknown[],
  /** Each field a problem put the cursor in, by id. */
  focused: [] as string[],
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
  offDisk: {
    warning: undefined as string | undefined,
    /** What useSandboxOrgs says of the whole list: no repository on the disk. */
    disk: undefined as string | undefined,
  },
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
// a box drawn with what it holds: its id, whether it is ticked, whether it can be changed
vi.mock('@/components/ui/Checkbox/Checkbox', () => ({
  Checkbox: ({
    id,
    checked,
    disabled,
    label,
  }: {
    id?: string;
    checked: boolean;
    disabled?: boolean;
    label?: string;
  }) => (
    <label>
      <input
        type='checkbox'
        id={id}
        checked={checked}
        disabled={disabled}
        readOnly
        data-track-category='TEST-ONLY'
        data-track-name='TEST-ONLY'
      />
      {label}
    </label>
  ),
}));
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
  // a change there is, so the form sends it
  sandboxProfileChanges: () => ({ name: 'TEST-ONLY changed' }),
  submitSandboxEnvironmentRequest: nothing,
  submitSandboxProfileEdit: (_userId: string, _profile: unknown, changes: unknown) => {
    sent.push(changes);
    return Promise.resolve();
  },
}));
// the real rules, the ones claw-auth uses
vi.mock(
  '@/services/claw/sandboxPushBranches',
  async () => import('../../../../services/claw/sandboxPushBranches'),
);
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
    get diskWarning() {
      return offDisk.disk;
    },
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
import {
  firstProblem,
  NO_DISK_BUILD_COMMANDS_TEXT,
  PREBUILD_DISK_HINT,
  RepositoryNotes,
  SandboxEnvironmentRequestPage,
  toFields,
} from '../SandboxEnvironmentRequestForm';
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
  // the service's own new row: read only, on main, no branches
  for (const key of Object.keys(newRepo)) delete newRepo[key];
  Object.assign(newRepo, { url: '', branch: 'main', folder: '', access: 'r', push: [] });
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

  /** The notes under the repositories, for a list of one repository, with a pre-built disk or none. */
  const notesOf = (prebuildDisk: boolean): string =>
    renderToStaticMarkup(
      <RepositoryNotes
        urls={['https://github.com/acme/web.git']}
        gitOrgs={{
          refusalOf: () => undefined,
          warningOf: () => offDisk.warning,
          diskWarning: offDisk.disk,
        }}
        prebuildDisk={prebuildDisk}
      />,
    );

  it('says, under a repository, that the builder leaves it off the disk, as a note that sends the request all the same, only with a pre-built disk', () => {
    offered.workspaces = [{ id: 'ws-1', name: 'Acme web team' }];
    offDisk.warning =
      'not put on the disk (it is on Bitbucket). Each sandbox clones it when it starts.';
    try {
      const notes = notesOf(true);
      expect(notes).toContain('role="status"');
      expect(textOf(notes)).toContain(`Repository 1: ${offDisk.warning}`);
      expect(notes).not.toContain('role="alert"');
      // the form starts with no pre-built disk: nothing is said of a disk there is not
      expect(notesOf(false)).toBe('');
      const page = requestForm('ws-1');
      expect(textOf(page)).not.toContain(offDisk.warning);
      expect(page).not.toContain('<button disabled="">Send for review</button>');
    } finally {
      offDisk.warning = undefined;
    }
  });

  it('says, under the repositories, that no repository would be on the disk, as a note that sends the request all the same, only with a pre-built disk', () => {
    offered.workspaces = [{ id: 'ws-1', name: 'Acme web team' }];
    offDisk.disk =
      'No repository on this list is public on GitHub, so the builder puts no code on the disk.';
    try {
      expect(notesOf(true)).toContain(
        `role="status" class="rounded-lg border border-warning/50 bg-warning/5 p-2 text-sm text-foreground">${offDisk.disk}</p>`,
      );
      expect(notesOf(false)).not.toContain('puts no code on the disk');
      const page = requestForm('ws-1');
      expect(page).not.toContain('puts no code on the disk');
      expect(page).not.toContain('<button disabled="">Send for review</button>');
    } finally {
      offDisk.disk = undefined;
    }
    expect(requestForm('ws-1')).not.toContain('puts no code on the disk');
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

describe('the choice of a pre-built disk', () => {
  /** A form that can be sent, with no pre-built disk. */
  const STATE: Parameters<typeof firstProblem>[0] = {
    name: 'acme-web',
    displayName: 'Acme web',
    description: '',
    workspaceId: 'ws-1',
    repos: [
      { url: 'https://github.com/acme/web.git', branch: 'main', folder: '', access: 'r', push: [] },
    ],
    steps: [{ type: 'install', packages: ['.'] }],
    ports: [],
    sessionMinutes: '',
    idleMinutes: '',
    extraBuildCommands: '',
    image: 'golden',
    prebuildDisk: false,
    diskSize: '60Gi',
    resources: 'standard',
    warmCount: '1',
    env: [],
    network: 'package-sites',
  };
  const lists = LISTS as unknown as Parameters<typeof firstProblem>[1];

  it('offers it unticked in the request form, says what each answer means, and asks no disk size or build commands then', () => {
    const page = requestForm();
    const box = /<input[^>]*id="env-request-prebuild-disk"[^>]*>/.exec(page)?.[0] ?? '';
    expect(box).toContain('type="checkbox"');
    expect(box).not.toMatch(/checked/);
    expect(textOf(page)).toContain('Pre-build a disk');
    expect(page).toContain(PREBUILD_DISK_HINT);
    expect(PREBUILD_DISK_HINT).toMatch(/^Ticked: .*Not ticked: no disk/);
    expect(page).not.toContain('Disk size');
    expect(page).not.toContain('Extra build commands');
    expect(page).not.toContain('data-trigger="env-request-disk"');
  });

  it('sends no disk, no disk size and no build commands when unticked; all of them when ticked', () => {
    const off = toFields(STATE);
    expect(off).not.toHaveProperty('prebuildDisk');
    expect(off).not.toHaveProperty('diskSize');
    expect(off).not.toHaveProperty('extraBuildCommands');
    expect(off.steps).toEqual([{ type: 'install', packages: ['.'] }]);
    expect(
      toFields({ ...STATE, prebuildDisk: true, extraBuildCommands: 'npm run build' }),
    ).toMatchObject({
      prebuildDisk: true,
      diskSize: '60Gi',
      extraBuildCommands: 'npm run build',
    });
    expect(firstProblem(STATE, lists)).toBeNull();
  });

  it('stops a form with build commands and no pre-built disk, and puts the cursor on the choice', () => {
    expect(firstProblem({ ...STATE, extraBuildCommands: 'npm run build' }, lists)).toEqual({
      field: 'env-request-prebuild-disk',
      message: NO_DISK_BUILD_COMMANDS_TEXT,
    });
    expect(firstProblem({ ...STATE, extraBuildCommands: ' \n' }, lists)).toBeNull();
    expect(
      firstProblem({ ...STATE, prebuildDisk: true, extraBuildCommands: 'npm run build' }, lists),
    ).toBeNull();
  });
});

describe("a repository's branches to push", () => {
  /** A form row's label, as the forms draw it. */
  const BRANCHES = 'Branches its sandboxes may push';
  const count = (page: string, text: string): number => page.split(text).length - 1;

  it('asks for them in the request form for a read and write repository only, with claw/* when none are named', () => {
    for (const key of Object.keys(newRepo)) delete newRepo[key];
    Object.assign(newRepo, {
      url: '',
      branch: 'main',
      folder: '',
      access: 'rw',
      push: ['dev', 'fix/*'],
    });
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

  /** The change form, opened on a profile whose repositories get what `repos` says, kept by the vault as `stored`. */
  function changeForm(repos: unknown, stored: Record<string, unknown> = {}): string {
    const client = new QueryClient();
    client.setQueryData(sandboxProfileToEditKey('acme-web'), {
      key: 'acme-web',
      baseHash: '0'.repeat(64),
      stored,
      config: {
        name: 'Acme web',
        description: '',
        repoUrl: 'https://github.com/acme/web.git',
        defaultBranch: 'main',
        workDir: '/workspace/web',
        steps: [],
        auxRepos: [
          {
            name: 'lib',
            url: 'https://github.com/acme/lib.git',
            defaultBranch: 'main',
            workDir: '/workspace/lib',
          },
        ],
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
      {
        repo: 'github.com/acme/web',
        url: 'https://github.com/acme/web.git',
        branch: 'main',
        folder: 'web',
        access: 'rw',
        push: ['dev'],
        from: 'approved',
      },
      {
        repo: 'github.com/acme/lib',
        url: 'https://github.com/acme/lib.git',
        branch: 'main',
        folder: 'lib',
        access: 'r',
        from: 'approved',
      },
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
    expect(textOf(page)).toContain(
      'can be changed: read only or read and write, and the branches they may push',
    );
  });

  it('shows in the change form whether the environment has a pre-built disk, ticked or not, and lets nobody change it', () => {
    const box = (page: string): string =>
      /<input[^>]*id="profile-edit-prebuild-disk"[^>]*>/.exec(page)?.[0] ?? '';
    const withDisk = changeForm(null, {
      approvedRequest: { fields: { prebuildDisk: true, diskSize: '60Gi' }, files: [] },
    });
    expect(box(withDisk)).toMatch(/checked=""/);
    expect(box(withDisk)).toMatch(/disabled=""/);
    expect(textOf(withDisk)).toContain('make a new environment to change it');
    expect(textOf(withDisk)).toContain(
      'A new install step may install packages only in one of those',
    );
    for (const stored of [
      {},
      { approvedRequest: { fields: {}, files: [] } },
      { approvedRequest: { fields: { prebuildDisk: false } } },
    ]) {
      const page = changeForm(null, stored);
      expect(box(page)).not.toMatch(/checked/);
      expect(box(page)).toMatch(/disabled=""/);
      expect(textOf(page)).toContain('its install steps run there, for any repository');
    }
  });

  it('says so, and offers no switch, when claw-auth could not say what the repositories get', () => {
    const page = changeForm(null);
    expect(page).not.toContain('data-trigger="profile-edit-access-');
    expect(textOf(page)).toContain(
      'The access of these repositories could not be read, so it can&#x27;t be changed',
    );
  });

  /** The words a person reads for one refused branch list, under its repository. */
  const NOT_A_PATTERN =
    'must be a branch name such as &quot;dev&quot;, or a start followed by &quot;*&quot; such as &quot;fix/*&quot; (never &quot;*&quot; alone, and nothing that covers main, master or a branch whose name starts with &quot;release&quot;)';

  it('says under each repository of the request form why its list would be refused, each branch on its own line', () => {
    for (const key of Object.keys(newRepo)) delete newRepo[key];
    try {
      const refused = ['*', 'main', 'master', 'release*', 'release/x'];
      Object.assign(newRepo, {
        url: '',
        branch: 'trunk',
        folder: '',
        access: 'rw',
        push: ['dev', ...refused],
      });
      const page = requestForm();
      for (const branch of refused) {
        expect(page).toContain(
          `<li>Repository 1, branches to push: &quot;${branch}&quot; ${NOT_A_PATTERN}</li>`,
        );
      }
      expect(page).not.toContain('&quot;dev&quot; must be');
      Object.assign(newRepo, { push: ['tr*'] });
      expect(textOf(requestForm())).toContain(
        'Repository 1, branches to push: &quot;tr*&quot; covers the repository&#x27;s own branch, which takes work by pull request only',
      );
      Object.assign(newRepo, { push: Array.from({ length: 33 }, (_, at) => `dev-${at}`) });
      expect(textOf(requestForm())).toContain(
        'Repository 1, branches to push: at most 32 branches',
      );
      Object.assign(newRepo, { access: 'r', push: ['dev'] });
      expect(textOf(requestForm())).toContain(
        'Repository 1, branches to push: a read-only repository is never pushed to, so it has no branches',
      );
      // a list that can be sent: nothing said
      Object.assign(newRepo, { access: 'rw', push: ['dev', 'fix/*'] });
      expect(requestForm()).not.toContain('branches to push:');
    } finally {
      for (const key of Object.keys(newRepo)) delete newRepo[key];
    }
  });

  it('sends no request whose list would be refused, and puts the cursor on that list', () => {
    const repo = {
      url: 'https://github.com/acme/web.git',
      branch: 'main',
      folder: '',
      access: 'rw' as const,
      push: ['dev'],
    };
    const state: Parameters<typeof firstProblem>[0] = {
      name: 'acme-web',
      displayName: 'Acme web',
      description: '',
      workspaceId: 'ws-1',
      repos: [repo, { ...repo, url: 'https://github.com/acme/lib.git', push: ['claw/*'] }],
      steps: [],
      ports: [],
      sessionMinutes: '',
      idleMinutes: '',
      extraBuildCommands: '',
      image: 'golden',
      prebuildDisk: true,
      diskSize: '60Gi',
      resources: '',
      warmCount: '1',
      env: [],
      network: 'none',
    };
    const lists = LISTS as unknown as Parameters<typeof firstProblem>[1];
    expect(firstProblem(state, lists)).toBeNull();
    const second = (next: Partial<typeof repo>) => ({
      ...state,
      repos: [repo, { ...repo, ...next }],
    });
    expect(firstProblem(second({ push: ['dev', '*'] }), lists)).toEqual({
      field: 'env-request-repo-push-1',
      message: `Repository 2, branches to push: "*" ${NOT_A_PATTERN.replaceAll('&quot;', '"')}`,
    });
    expect(
      firstProblem(second({ push: Array.from({ length: 33 }, (_, at) => `dev-${at}`) }), lists),
    ).toEqual({
      field: 'env-request-repo-push-1',
      message: 'Repository 2, branches to push: at most 32 branches',
    });
    expect(firstProblem(second({ access: 'r' as never, push: ['dev'] }), lists)).toEqual({
      field: 'env-request-repo-access-1',
      message:
        'Repository 2, branches to push: a read-only repository is never pushed to, so it has no branches; choose read and write, or leave the list empty',
    });
  });

  describe('the change form', () => {
    beforeEach(() => {
      sent.length = 0;
      focused.length = 0;
      vi.stubGlobal('document', {
        getElementById: (id: string) => ({ focus: () => focused.push(id) }),
      });
    });
    const web = {
      repo: 'github.com/acme/web',
      url: 'https://github.com/acme/web.git',
      branch: 'main',
      folder: 'web',
      from: 'approved',
    };
    const lib = {
      repo: 'github.com/acme/lib',
      url: 'https://github.com/acme/lib.git',
      branch: 'trunk',
      folder: 'lib',
      from: 'approved',
    };
    /** Send for review clicked on the change form drawn with `repos`; then what was sent. */
    const clickSend = async (repos: unknown): Promise<unknown[]> => {
      changeForm(repos);
      clicks.get('Send for review')?.();
      await new Promise(resolve => setTimeout(resolve, 0));
      return sent;
    };

    it('says under each repository why its list would be refused, and sends nothing', async () => {
      const page = changeForm([
        { ...web, access: 'rw', push: ['dev', 'master'] },
        { ...lib, access: 'rw', push: ['tr*'] },
      ]);
      expect(page).toContain(
        `<li>github.com/acme/web, branches to push: &quot;master&quot; ${NOT_A_PATTERN}</li>`,
      );
      expect(textOf(page)).toContain(
        'github.com/acme/lib, branches to push: &quot;tr*&quot; covers the repository&#x27;s own branch',
      );
      expect(
        await clickSend([
          { ...web, access: 'rw', push: ['dev', 'master'] },
          { ...lib, access: 'r' },
        ]),
      ).toEqual([]);
      expect(focused).toEqual(['profile-edit-push-github.com/acme/web']);
      expect(
        await clickSend([
          { ...web, access: 'rw', push: ['dev'] },
          { ...lib, access: 'r', push: ['dev'] },
        ]),
      ).toEqual([]);
      expect(focused).toEqual([
        'profile-edit-push-github.com/acme/web',
        'profile-edit-access-github.com/acme/lib',
      ]);
    });

    it('sends a change whose lists can be sent', async () => {
      expect(
        await clickSend([
          { ...web, access: 'rw', push: ['dev', 'fix/*'] },
          { ...lib, access: 'r' },
        ]),
      ).toEqual([{ name: 'TEST-ONLY changed' }]);
      expect(focused).toEqual([]);
    });
  });
});
