import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileEditAskHash } from '../../../../../../packages/xyne-claw-shared/src/sandbox-env/asks';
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
const asked = vi.fn<(what: { environment: string; requestId: string; hash: string }) => void>();
const sealed = vi.fn<(key: unknown, typed: unknown) => void>();
vi.mock('../clawDevice', () => ({
  clawAdminPasskeyHeaders: passkey,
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
  isStoredProfile,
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
  // an old row: an empty folder stays as it is, or the change would touch a step nobody changed
  steps: [{ type: 'run' as const, label: 'start', cmd: 'make up', cwd: '' }],
};

const profile = (over: Partial<SandboxProfileToEdit> = {}): SandboxProfileToEdit => ({
  key: 'acme-web',
  generated: false,
  workspaceId: 'ws-1',
  baseHash: 'a'.repeat(64),
  stored: STORED,
  config: STORED,
  waitingRequestId: null,
  ...over,
});

const form = (over: Partial<SandboxProfileForm> = {}): SandboxProfileForm => ({
  name: STORED.name,
  description: STORED.description,
  sessionTimeoutMs: STORED.sessionTimeoutMs,
  idleTimeoutMs: undefined,
  steps: STORED.steps,
  pushBranches: {},
  addRepos: [],
  workspaceId: '',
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

  it('is the whole map of branches when one changed, and null when none is named any more', () => {
    const app = 'github.com/acme/web';
    const named = profile({ config: { ...STORED, pushBranches: { [app]: ['dev', 'fix/*'] } } });
    expect(sandboxProfileChanges(named, form({ pushBranches: { [app]: 'dev, fix/*' } }))).toEqual(
      {},
    );
    expect(
      sandboxProfileChanges(named, form({ pushBranches: { [app]: ' dev ,claw/*,' } })),
    ).toEqual({
      pushBranches: { [app]: ['dev', 'claw/*'] },
    });
    expect(sandboxProfileChanges(named, form({ pushBranches: { [app]: ' ' } }))).toEqual({
      pushBranches: null,
    });
    expect(sandboxProfileChanges(profile(), form({ pushBranches: { [app]: '' } }))).toEqual({});
  });

  it('names a workspace only for a profile that has none', () => {
    const typed = form({ workspaceId: 'ws-2' });
    expect(sandboxProfileChanges(profile(), typed)).toEqual({});
    expect(sandboxProfileChanges(profile({ workspaceId: null }), typed)).toEqual({
      workspaceId: 'ws-2',
    });
  });
});

describe('sending a change', () => {
  const ORG = 'github.com/acme';
  const hashed = (text: string): string => createHash('sha256').update(text).digest('hex');
  const choices = (orgs: unknown[] = []): void => {
    answers['POST /orgs'] = { orgs, refused: [], requestId: 'r1', clawOrg: 'org-1' };
  };

  it('signs the whole profile after the change, made of the stored one, and sends only what changed', async () => {
    choices();
    // what the form does not show is signed and stays too: here the record of an environment's request
    const stored = { ...STORED, approvedRequest: { fields: {}, files: [] }, workspaceId: 'ws-1' };
    const baseHash = await sandboxProfileConfigHash(stored);
    const opened = profile({ baseHash, stored });
    await submitSandboxProfileEdit('u1', opened, { name: 'Acme', sessionTimeoutMs: null });
    const { sessionTimeoutMs: _gone, workspaceId: _row, ...kept } = stored;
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
    expect(calls.map(call => [`${call.method} ${call.path}`, call.body])).toEqual([
      ['POST /orgs', { repos: [], forEdit: true }],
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

  it('signs an added repository, the first token of its org and a workspace with it', async () => {
    choices([{ org: ORG, state: 'missing' }]);
    const addRepos = [{ url: 'https://github.com/acme/docs.git', branch: 'main' }];
    const baseHash = await sandboxProfileConfigHash(STORED);
    const token = `github_pat_${'TESTONLY'.repeat(4)}`;
    await submitSandboxProfileEdit(
      'u1',
      profile({ baseHash }),
      { addRepos, workspaceId: 'ws-2' },
      { [ORG]: token },
    );
    const hash = await profileEditAskHash({
      key: 'acme-web',
      baseHash,
      workspaceId: 'ws-2',
      config: {
        ...STORED,
        auxRepos: [
          {
            name: 'docs',
            url: addRepos[0]!.url,
            defaultBranch: 'main',
            workDir: '/workspace/docs',
          },
        ],
      },
      orgTokens: { [ORG]: hashed('TEST-ONLY-box') },
    });
    expect(calls[0]?.body).toEqual({ repos: [addRepos[0]!.url], forEdit: true });
    expect(calls[1]?.body).toEqual({
      baseHash,
      changes: { addRepos, workspaceId: 'ws-2' },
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
    ['a workspace nobody saw', p => ({ edit: { ...p, workspaceId: 'ws-9' } })],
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

  it('knows when the values shown as "now" are not the stored profile', async () => {
    const proposal = await edit();
    expect(await isStoredProfile(STORED, proposal)).toBe(true);
    expect(await isStoredProfile({ ...STORED, name: 'Other' }, proposal)).toBe(false);
  });
});
