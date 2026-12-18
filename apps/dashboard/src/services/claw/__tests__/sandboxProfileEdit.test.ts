import { beforeEach, describe, expect, it, vi } from 'vitest';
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
const sealed = vi.fn<(...args: unknown[]) => Promise<Record<string, string>>>();
vi.mock('../clawDevice', () => ({
  clawAdminPasskeyHeaders: passkey,
  clawTypedKeyBox: sealed,
}));

const {
  approveSandboxEnvironmentRequest,
  isStoredProfile,
  sandboxProfileChanges,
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
  sealed.mockReset().mockResolvedValue({ sealed: 'box' });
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
  it('asks for git orgs only when repositories are added, as an edit', async () => {
    await submitSandboxProfileEdit('u1', profile(), { name: 'Acme' });
    expect(calls.map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /profiles/acme-web/edits',
    ]);
    expect(calls[0]?.body).toEqual({ baseHash: 'a'.repeat(64), changes: { name: 'Acme' } });

    calls = [];
    answers['POST /orgs'] = { orgs: [], refused: [], requestId: 'r1' };
    const addRepos = [{ url: 'https://github.com/acme/docs.git', branch: 'main' }];
    await submitSandboxProfileEdit('u1', profile(), { addRepos });
    expect(calls[0]?.body).toEqual({ repos: [addRepos[0]?.url], forEdit: true });
    expect(calls[1]?.body).toEqual({ baseHash: 'a'.repeat(64), changes: { addRepos } });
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
