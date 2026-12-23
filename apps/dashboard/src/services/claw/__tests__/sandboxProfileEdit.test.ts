import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileEditAskHash } from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/asks';
import { environmentRequest } from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import { editedConfig } from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/profile-changes';
import {
  sandboxProfileConfigHash,
  sandboxProfileEditTarget,
  type SandboxProfileEdit,
} from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/passkey-actions';
import type {
  SandboxEnvironmentRequestDetail,
  SandboxProfileForm,
  SandboxProfileToEdit,
} from '../sandboxEnvironmentRequestsService';

const passkey = vi.fn<(action: string, target: string) => Promise<Record<string, string>>>();
const listPasskey = vi.fn<(clawOrg: string) => Promise<Record<string, string>>>();
const asked = vi.fn<(what: { environment: string; requestId: string; hash: string }) => void>();
const sealed = vi.fn<(key: unknown, typed: unknown) => void>();
vi.mock('../clawDevice', () => ({
  clawAdminPasskeyHeaders: passkey,
  clawOrgTokensPasskeyHeaders: listPasskey,
  clawSandboxAsk: (what: { environment: string; requestId: string; hash: string }) => {
    asked(what);
    return Promise.resolve({ hash: what.hash, deviceSignature: 'TEST-ONLY-ask' });
  },
  clawOrgTokenBox: (key: unknown, typed: unknown) => {
    sealed(key, typed);
    return Promise.resolve({ box: 'TEST-ONLY-box', deviceSignature: 'TEST-ONLY-signature' });
  },
}));
vi.mock('../gitOrgTokenKey', () => ({ GIT_ORG_TOKEN_KEY: { kid: '7' } }));

const {
  approveSandboxEnvironmentRequest,
  CHECK_REPOSITORIES_TEXT,
  isStoredProfile,
  NEW_SANDBOX_REPO,
  repoAccessForm,
  sandboxProfileChanges,
  SANDBOX_PROFILE_CHANGED_TEXT,
  SANDBOX_REQUEST_CHANGED_TEXT,
  submitSandboxProfileEdit,
} = await import('../sandboxEnvironmentRequestsService');

const STORED = {
  name: 'Acme web',
  description: 'The shop',
  repoUrl: 'https://github.com/acme/web.git',
  defaultBranch: 'main',
  workDir: '/workspace/web',
  sessionTimeoutMs: 3_600_000,
  // an empty folder stays as it is, or the change would touch a step nobody changed
  steps: [{ type: 'run' as const, label: 'start', cmd: 'make up', cwd: '' }],
};

const profile = (over: Partial<SandboxProfileToEdit> = {}): SandboxProfileToEdit => ({
  key: 'acme-web',
  baseHash: 'a'.repeat(64),
  stored: STORED,
  config: STORED,
  repos: [
    {
      repo: 'github.com/acme/web',
      url: STORED.repoUrl,
      branch: 'main',
      folder: 'web',
      access: 'rw',
      from: 'approved',
    },
  ],
  waitingRequestId: null,
  ...over,
});

const omitFolder = ({
  folder: _folder,
  ...rest
}: {
  url: string;
  branch: string;
  folder: string;
}) => rest;

const form = (over: Partial<SandboxProfileForm> = {}): SandboxProfileForm => ({
  name: STORED.name,
  description: STORED.description,
  sessionTimeoutMs: STORED.sessionTimeoutMs,
  idleTimeoutMs: undefined,
  steps: STORED.steps,
  addRepos: [],
  repoAccess: repoAccessForm(profile().repos),
  ...over,
});

interface Call {
  path: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}
let calls: Call[];
let answers: Record<string, unknown>;

beforeEach(() => {
  calls = [];
  answers = {};
  passkey.mockReset().mockResolvedValue({ 'x-claw-admin-passkey': 'proof' });
  listPasskey.mockReset().mockResolvedValue({ 'x-claw-org-tokens-passkey': 'list-proof' });
  asked.mockReset();
  sealed.mockReset();
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const path = url.slice(url.indexOf('/sandbox-environment-requests') + 29);
    const method = init.method ?? 'GET';
    calls.push({
      path,
      method,
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    return Promise.resolve(Response.json({ data: answers[`${method} ${path}`] ?? {} }));
  });
});

describe('what the form sends of a changed profile', () => {
  it('is empty when nothing changed, also when the stored steps hold empty fields', () => {
    expect(sandboxProfileChanges(profile(), form())).toEqual({});
  });

  it('starts a new repository row read only, here and in the request form, and sends it so unless another is picked', () => {
    expect(NEW_SANDBOX_REPO).toEqual({
      url: '',
      branch: 'main',
      folder: '',
      access: 'r',
      push: [],
    });
    const url = 'https://github.com/acme/docs.git';
    expect(
      sandboxProfileChanges(profile(), form({ addRepos: [{ ...NEW_SANDBOX_REPO, url }] })),
    ).toEqual({ addRepos: [{ url, branch: 'main', access: 'r' }] });
  });

  it('sends each added repository with the access picked for it', () => {
    const addRepos = [
      {
        url: ' https://github.com/acme/docs.git ',
        branch: 'main',
        folder: '',
        access: 'r' as const,
        push: [],
      },
      {
        url: 'https://github.com/acme/api.git',
        branch: 'v2',
        folder: 'api2',
        access: 'rw' as const,
        push: [],
      },
    ];
    expect(sandboxProfileChanges(profile(), form({ addRepos }))).toEqual({
      addRepos: [
        { url: 'https://github.com/acme/docs.git', branch: 'main', access: 'r' },
        { url: 'https://github.com/acme/api.git', branch: 'v2', folder: 'api2', access: 'rw' },
      ],
    });
  });

  it("sends an added read and write repository's branches, and none for a read only one", () => {
    const repo = { url: 'https://github.com/acme/api.git', branch: 'main', folder: '' };
    expect(
      sandboxProfileChanges(
        profile(),
        form({
          addRepos: [
            { ...repo, access: 'rw', push: ['claw/*', 'api/*'] },
            { ...repo, url: 'https://github.com/acme/docs.git', access: 'r', push: ['left'] },
          ],
        }),
      ),
    ).toEqual({
      addRepos: [
        { ...omitFolder(repo), access: 'rw', push: ['claw/*', 'api/*'] },
        { ...omitFolder(repo), url: 'https://github.com/acme/docs.git', access: 'r' },
      ],
    });
  });

  it("sends a repository's new access and branches, only when they differ from what its sandboxes get now", () => {
    const web = 'github.com/acme/web';
    expect(form().repoAccess).toEqual({ [web]: { access: 'rw', push: [] } });
    // read and write to read only: no list goes with it, whatever was typed
    expect(
      sandboxProfileChanges(
        profile(),
        form({ repoAccess: { [web]: { access: 'r', push: ['dev'] } } }),
      ),
    ).toEqual({ repoAccess: [{ repo: web, access: 'r' }] });
    expect(
      sandboxProfileChanges(
        profile(),
        form({ repoAccess: { [web]: { access: 'rw', push: ['claw/*', 'dev'] } } }),
      ),
    ).toEqual({ repoAccess: [{ repo: web, access: 'rw', push: ['claw/*', 'dev'] }] });
    // read only to read and write, from a profile whose repository can only be fetched now
    const fetchOnly = profile({ repos: [{ ...profile().repos![0]!, access: 'r' }] });
    expect(
      sandboxProfileChanges(fetchOnly, form({ repoAccess: { [web]: { access: 'rw', push: [] } } })),
    ).toEqual({ repoAccess: [{ repo: web, access: 'rw' }] });
    // as it is: nothing
    expect(
      sandboxProfileChanges(fetchOnly, form({ repoAccess: repoAccessForm(fetchOnly.repos) })),
    ).toEqual({});
    // claw-auth could not say what they get: nothing about access is sent
    expect(
      sandboxProfileChanges(
        profile({ repos: null }),
        form({ repoAccess: { [web]: { access: 'r', push: [] } } }),
      ),
    ).toEqual({});
  });

  it('is only the changed fields; an emptied timeout goes back to the default', () => {
    expect(
      sandboxProfileChanges(
        profile(),
        form({ name: ' Acme ', sessionTimeoutMs: undefined, idleTimeoutMs: 60_000 }),
      ),
    ).toEqual({ name: 'Acme', sessionTimeoutMs: null, idleTimeoutMs: 60_000 });
  });

  it('leaves a stored step as it is and drops the empty optional fields of a new one', () => {
    const { steps } = sandboxProfileChanges(
      profile(),
      form({
        steps: [
          ...STORED.steps,
          { type: 'run', label: 'seed', cmd: 'make seed', cwd: '' },
          {
            type: 'devserver',
            name: 'web',
            cmd: 'make web',
            cwd: '/workspace/web',
            markerPath: '',
          },
        ],
      }),
    );
    expect(steps).toEqual([
      STORED.steps[0],
      { type: 'run', label: 'seed', cmd: 'make seed' },
      { type: 'devserver', name: 'web', cmd: 'make web', cwd: '/workspace/web' },
    ]);
  });
});

describe('sending a change', () => {
  const ORG = 'github.com/acme';
  const hashed = (text: string): string => createHash('sha256').update(text).digest('hex');
  const choices = (orgs: unknown[] = []): void => {
    answers['POST /orgs'] = {
      orgs,
      refused: [],
      offDisk: [],
      emptyDisk: null,
      requestId: 'r1',
      clawOrg: 'org-1',
    };
  };

  it('signs the whole profile after the change, made of the stored one, and sends only what changed', async () => {
    choices();
    // what the form does not show is signed and stays too: here the record of an environment's request
    const stored = { ...STORED, approvedRequest: { fields: {}, files: [] } };
    const baseHash = await sandboxProfileConfigHash(stored);
    const opened = profile({ baseHash, stored });
    await submitSandboxProfileEdit('u1', opened, { name: 'Acme', sessionTimeoutMs: null });
    const { sessionTimeoutMs: _gone, ...kept } = stored;
    const hash = await profileEditAskHash({
      key: 'acme-web',
      baseHash,
      config: { ...kept, name: 'Acme' },
    });
    expect(asked).toHaveBeenCalledExactlyOnceWith({
      environment: 'acme-web',
      requestId: 'r1',
      hash,
    });
    // no repository added: no git org to check, and no passkey for the org's list of git tokens
    expect(listPasskey).not.toHaveBeenCalled();
    expect(calls[1]?.headers).not.toHaveProperty('x-claw-org-tokens-passkey');
    expect(calls.map(call => [`${call.method} ${call.path}`, call.body])).toEqual([
      ['POST /orgs', { repos: [], forEdit: false }],
      [
        'POST /profiles/acme-web/edits',
        {
          baseHash,
          changes: { name: 'Acme', sessionTimeoutMs: null },
          requestId: 'r1',
          ask: { hash, deviceSignature: 'TEST-ONLY-ask' },
        },
      ],
    ]);
  });

  it('signs an added repository and the first token of its org', async () => {
    choices([{ org: ORG, state: 'missing' }]);
    const addRepos = [
      { url: 'https://github.com/acme/docs.git', branch: 'main', access: 'rw' as const },
    ];
    const baseHash = await sandboxProfileConfigHash(STORED);
    const token = `github_pat_${'TESTONLY'.repeat(4)}`;
    // the form's check of the added repository: its org has no token
    const checked = {
      orgs: [{ org: ORG, state: 'missing' as const }],
      refused: [],
      requestId: 'r0',
      clawOrg: 'org-1',
      repos: [addRepos[0]!.url],
    };
    // not checked, or another address checked: nothing is signed or sent
    for (const notChecked of [null, { ...checked, repos: ['https://github.com/acme/web.git'] }]) {
      await expect(
        submitSandboxProfileEdit(
          'u1',
          profile({ baseHash }),
          { addRepos },
          { [ORG]: token },
          notChecked,
        ),
      ).rejects.toThrow(CHECK_REPOSITORIES_TEXT);
    }
    expect([calls, asked.mock.calls, listPasskey.mock.calls]).toEqual([[], [], []]);
    await submitSandboxProfileEdit(
      'u1',
      profile({ baseHash }),
      { addRepos },
      { [ORG]: token },
      checked,
    );
    const hash = await profileEditAskHash({
      key: 'acme-web',
      baseHash,
      config: {
        ...STORED,
        auxRepos: [
          {
            name: 'docs',
            url: addRepos[0]!.url,
            defaultBranch: 'main',
            workDir: '/workspace/docs',
            access: 'rw',
          },
        ],
      },
      orgTokens: { [ORG]: hashed('TEST-ONLY-box') },
    });
    // a fresh id for the request, read with no address; claw-auth checks the orgs again with the passkey
    expect(calls[0]?.body).toEqual({ repos: [], forEdit: false });
    expect(listPasskey).toHaveBeenCalledExactlyOnceWith('org-1');
    expect(calls[1]?.headers).toMatchObject({ 'x-claw-org-tokens-passkey': 'list-proof' });
    expect(calls[1]?.body).toEqual({
      baseHash,
      changes: { addRepos },
      requestId: 'r1',
      ask: { hash, deviceSignature: 'TEST-ONLY-ask' },
      orgTokens: [{ org: ORG, box: 'TEST-ONLY-box', deviceSignature: 'TEST-ONLY-signature' }],
    });
    expect(JSON.stringify(calls)).not.toContain(token);
  });

  it.each([
    ['another profile than the one its hash names', { ...STORED, steps: [] }],
    ['no profile at all', undefined],
  ])('signs and sends nothing when claw-auth gave %s', async (_what, stored) => {
    const opened = profile({
      baseHash: await sandboxProfileConfigHash(STORED),
      stored: stored as unknown as SandboxProfileToEdit['stored'],
    });
    await expect(submitSandboxProfileEdit('u1', opened, { name: 'Acme' })).rejects.toThrow(
      SANDBOX_PROFILE_CHANGED_TEXT,
    );
    expect([asked.mock.calls, sealed.mock.calls, calls]).toEqual([[], [], []]);
  });
});

describe('approving a change of a profile', () => {
  const edit = async (): Promise<SandboxProfileEdit> => ({
    key: 'acme-web',
    baseHash: await sandboxProfileConfigHash(STORED),
    config: { ...STORED, name: 'Acme' },
    requestedBy: 'u2',
  });
  const shown = (
    proposal: SandboxProfileEdit,
    over: Partial<SandboxEnvironmentRequestDetail> = {},
  ): SandboxEnvironmentRequestDetail =>
    ({
      id: 'r1',
      name: proposal.key,
      kind: 'profile-edit',
      requestedBy: { id: 'u2' },
      requestedByYou: false,
      orgTokens: {},
      orgs: [],
      preview: null,
      edit: { proposal, before: STORED, workspaceId: 'ws-1', problems: [] },
      alreadyApproved: false,
      ...over,
    }) as unknown as SandboxEnvironmentRequestDetail;

  it('asks the passkey for exactly the change that was shown', async () => {
    const proposal = await edit();
    answers['POST /r1/approval'] = { edit: proposal };
    await approveSandboxEnvironmentRequest('u1', shown(proposal));
    expect(passkey).toHaveBeenCalledExactlyOnceWith(
      'sandbox-profile-edit',
      await sandboxProfileEditTarget('r1', proposal),
    );
    expect(calls.map(call => call.path)).toEqual(['/r1/approval', '/r1/approve']);
    expect(calls[1]?.headers['x-claw-admin-passkey']).toBe('proof');
  });

  it.each<[string, (proposal: SandboxProfileEdit) => object]>([
    ['another command', p => ({ edit: { ...p, config: { ...p.config, steps: [] } } })],
    ['another profile', p => ({ edit: { ...p, key: 'other' } })],
    ['a workspace, which no change has', p => ({ edit: { ...p, workspaceId: 'ws-9' } })],
    [
      'a git token nobody saw',
      p => ({ edit: { ...p, orgTokens: { 'github.com/acme': '0'.repeat(64) } } }),
    ],
    ['another requester', p => ({ edit: { ...p, requestedBy: 'u1' } })],
  ])('never asks the passkey for %s', async (_, prepared) => {
    const proposal = await edit();
    answers['POST /r1/approval'] = prepared(proposal);
    await expect(approveSandboxEnvironmentRequest('u1', shown(proposal))).rejects.toThrow(
      SANDBOX_REQUEST_CHANGED_TEXT,
    );
    expect(passkey).not.toHaveBeenCalled();
    expect(calls.map(call => call.path)).toEqual(['/r1/approval']);
  });

  it('prepares nothing for a change with problems', async () => {
    const proposal = await edit();
    const detail = shown(proposal, {
      edit: { proposal, before: STORED, workspaceId: 'ws-1', problems: ['it changed since'] },
    });
    await expect(approveSandboxEnvironmentRequest('u1', detail)).rejects.toThrow();
    expect(calls.filter(call => call.method === 'POST')).toEqual([]);
  });

  it('finishes one that had taken effect already, without a passkey', async () => {
    const proposal = await edit();
    const request = { id: 'r1', kind: 'profile-edit', name: 'acme-web' };
    answers['POST /r1/approval'] = { approved: request };
    const detail = shown(proposal, {
      edit: { proposal: null, before: null, workspaceId: null, problems: ['it changed since'] },
      alreadyApproved: true,
    });
    expect(await approveSandboxEnvironmentRequest('u1', detail)).toEqual(request);
    expect(passkey).not.toHaveBeenCalled();
    expect(calls.map(call => call.path)).toEqual(['/r1/approval']);
  });

  describe("a change of a repository's access", () => {
    // an environment as its approval stored it: the profile, and the record its approval keeps
    const environment = environmentRequest({
      requestId: 'req-1',
      fields: {
        name: 'acme-web',
        displayName: 'Acme web',
        description: '',
        workspaceId: 'ws_1',
        repos: [{ url: 'https://github.com/acme/web.git', branch: 'main', access: 'rw' }],
        steps: [],
        ports: {},
        image: 'golden',
        diskSize: '60Gi',
        resources: 'standard',
        warmCount: 0,
        env: [],
        network: 'none',
      },
    }).config as unknown as Record<string, unknown>;
    const switched = async (before: Record<string, unknown>): Promise<SandboxProfileEdit> => ({
      key: 'acme-web',
      baseHash: await sandboxProfileConfigHash(before),
      config: editedConfig(before, {
        repoAccess: [{ repo: 'github.com/acme/web', access: 'rw', push: ['dev'] }],
      }),
      requestedBy: 'u2',
    });

    it('asks the passkey for it when this browser can work out what it does', async () => {
      const proposal = await switched(environment);
      answers['POST /r1/approval'] = { edit: proposal };
      await approveSandboxEnvironmentRequest(
        'u1',
        shown(proposal, {
          edit: { proposal, before: environment, workspaceId: 'ws-1', problems: [] },
        } as Partial<SandboxEnvironmentRequestDetail>),
      );
      expect(passkey).toHaveBeenCalledExactlyOnceWith(
        'sandbox-profile-edit',
        await sandboxProfileEditTarget('r1', proposal),
      );
    });

    it('never asks it when the stored profile has no record of what was approved', async () => {
      const { approvedRequest: _record, ...bare } = environment;
      const proposal = await switched(bare);
      answers['POST /r1/approval'] = { edit: proposal };
      await expect(
        approveSandboxEnvironmentRequest(
          'u1',
          shown(proposal, {
            edit: { proposal, before: bare, workspaceId: 'ws-1', problems: [] },
          } as Partial<SandboxEnvironmentRequestDetail>),
        ),
      ).rejects.toThrow(SANDBOX_REQUEST_CHANGED_TEXT);
      expect(passkey).not.toHaveBeenCalled();
    });
  });

  it('knows when the values shown as "now" are not the stored profile', async () => {
    const proposal = await edit();
    expect(await isStoredProfile(STORED, proposal)).toBe(true);
    expect(await isStoredProfile({ ...STORED, name: 'Other' }, proposal)).toBe(false);
  });
});
