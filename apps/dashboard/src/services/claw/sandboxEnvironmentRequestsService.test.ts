/* eslint-disable @typescript-eslint/naming-convention -- keyed by file paths, header names and what each case changes */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { environmentAskHash } from '../../../../../packages/xyne-claw-shared/src/sandbox-env/asks';
import {
  environmentApproval,
  type EnvironmentFields,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import {
  sandboxEnvApproveTarget,
  sandboxProfileEditTarget,
  type SandboxProfileEdit,
} from '../../../../../packages/xyne-claw-shared/src/sandbox-env/passkey-actions';
import { SANDBOX_ENV_APPROVE_TARGET_CASE } from '../../../../../packages/xyne-claw-shared/src/sandbox-env/passkey-actions.cases';

const sent = vi.hoisted(
  () =>
    [] as Array<{
      path: string;
      init: { method?: string; body?: string; headers?: Record<string, string> };
    }>,
);
const device = vi.hoisted(() => ({
  passkeys: [] as Array<[action: string, target: string]>,
  /** The next passkey prompt is cancelled, after `skip` more. */
  cancel: false,
  skip: 0,
  /** Whether this prompt is the one cancelled. */
  cancelled(): boolean {
    if (!this.cancel) return false;
    if (this.skip > 0) {
      this.skip -= 1;
      return false;
    }
    this.cancel = false;
    return true;
  },
  asked: [] as Array<{ environment: string; requestId: string; hash: string }>,
  sealed: [] as Array<{
    kid: string;
    typed: { path: string; clawOrg: string; org: string; token: string };
  }>,
}));
// claw-auth's answers: each request's detail, and what approving it would send the data plane
const answers = vi.hoisted(() => ({ byPath: {} as Record<string, unknown> }));
vi.mock('./clawRequest', async original => ({
  ...(await original<typeof import('./clawRequest')>()),
  CLAW_API_BASE: '/claw',
  clawApiRequest: vi.fn((path: string, init: { method?: string; body?: string }) => {
    sent.push({ path, init });
    const answer = answers.byPath[path];
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? {});
  }),
}));
// the passkey prompt is device.ts's; here: what is asked for
vi.mock('./clawDevice', () => ({
  clawProofErrorText: (reason: unknown) =>
    reason === 'admin-passkey-required' ? 'Confirm with your passkey to do this.' : null,
  clawAdminPasskeyHeaders: vi.fn((action: string, target: string) => {
    device.passkeys.push([action, target]);
    if (device.cancelled()) return Promise.reject(new Error('passkey-cancelled'));
    return Promise.resolve({ 'x-claw-admin-passkey': `TEST-ONLY-passkey:${action}:${target}` });
  }),
  // one read of the org's list of git tokens, in its own header
  clawOrgTokensPasskeyHeaders: vi.fn((clawOrg: string) => {
    device.passkeys.push(['sandbox-org-tokens-list', clawOrg]);
    if (device.cancelled()) return Promise.reject(new Error('passkey-cancelled'));
    return Promise.resolve({ 'x-claw-org-tokens-passkey': `TEST-ONLY-list:${clawOrg}` });
  }),
  clawSandboxAsk: vi.fn((what: { environment: string; requestId: string; hash: string }) => {
    device.asked.push(what);
    return Promise.resolve({ hash: what.hash, deviceSignature: 'TEST-ONLY-ask' });
  }),
  // the encryption is org-token-box.ts's (its own tests); here: what is encrypted, with which key, and for what
  clawOrgTokenBox: vi.fn(
    (
      key: { kid: string },
      typed: { path: string; clawOrg: string; org: string; token: string },
    ) => {
      device.sealed.push({ kid: key.kid, typed });
      return Promise.resolve({
        box: `TEST-ONLY-box-${device.sealed.length}`,
        deviceSignature: 's',
      });
    },
  ),
}));
// the dashboard's own build has the key
const gatewayKey = vi.hoisted(() => ({
  GIT_ORG_TOKEN_KEY: { kid: '7' } as { kid: string } | null,
}));
vi.mock('./gitOrgTokenKey', () => gatewayKey);

const {
  approveSandboxEnvironmentRequest,
  CHECK_REPOSITORIES_TEXT,
  checkSandboxOrgs,
  copySandboxOrgTokenForGateway,
  downloadSandboxEnvironmentFiles,
  orgTokenText,
  OWN_SANDBOX_REQUEST_TEXT,
  PASSKEY_CANCELLED_TEXT,
  READ_ORG_TOKENS_FIRST_TEXT,
  readSandboxRequestOrgTokens,
  rejectSandboxEnvironmentRequest,
  replaceSandboxOrgToken,
  SANDBOX_REQUEST_CHANGED_TEXT,
  sandboxAdminActionErrorText,
  sandboxOrgTokenProblem,
  submitSandboxEnvironmentRequest,
  typedAddressRefusals,
} = await import('./sandboxEnvironmentRequestsService');
const { ClawApiError } = await import('./clawRequest');
type Fields = import('./sandboxEnvironmentRequestsService').SandboxEnvironmentFields;
type OrgState = import('./sandboxEnvironmentRequestsService').SandboxOrgState;
type Detail = import('./sandboxEnvironmentRequestsService').SandboxEnvironmentRequestDetail;

const REQUESTS = '/admin/sandbox-environment-requests';
const APPROVAL_PATH = `${REQUESTS}/req-test-only-1/approval`;
const ORG = 'github.com/acme';
const HASH = 'ab'.repeat(32);
/** Every field of a request, with a token for its one git org. */
const FIELDS: EnvironmentFields = {
  name: 'acme-web',
  displayName: 'Acme web',
  description: 'The web app.',
  workspaceId: 'ws-test-only',
  repos: [{ url: 'https://github.com/acme/web.git', branch: 'main', access: 'rw' }],
  steps: [{ type: 'services', cmd: 'pg_ctl start' }],
  ports: { web: 3000 },
  sessionTimeoutMs: 3_600_000,
  idleTimeoutMs: 600_000,
  extraBuildCommands: 'npm run build\n',
  image: 'golden',
  diskSize: '60Gi',
  resources: 'standard',
  warmCount: 1,
  env: [{ name: 'APP_MODE', value: 'test' }],
  network: 'none',
  orgTokens: { [ORG]: HASH },
};
const BUILDER = 'acme-web/Job.acme-web-golden-builder.yaml';
const BUILDER_TEXT = 'kind: Job\nspec: {}\n';
const FILES: Record<string, string> = {
  [BUILDER]: BUILDER_TEXT,
  'acme-web/proxy.yaml': 'port: 3131\n',
};
const NEW_TOKEN: OrgState[] = [{ org: ORG, state: 'new-token' }];
/** The request as the screen shows it. */
const shownRequest = (change: Record<string, unknown> = {}): Detail =>
  ({
    id: 'req-test-only-1',
    kind: 'environment',
    orgTokens: FIELDS.orgTokens,
    name: 'acme-web',
    workspaceId: 'ws-test-only',
    requestedBy: { id: 'user-test-only-1', name: null, email: null },
    requestedByYou: false,
    fields: FIELDS,
    alreadyApproved: false,
    orgs: NEW_TOKEN,
    orgTokensUnread: false,
    edit: null,
    preview: {
      ok: true,
      fingerprint: 'f',
      files: Object.entries(FILES).map(([path, content]) => ({ path, content, sha256: '' })),
    },
    warnings: null,
    ...change,
  }) as unknown as Detail;
/** What an honest claw-auth prepares for these fields and files, made with the function it uses itself. */
const approvalFor = (
  fields: unknown = FIELDS,
  files = FILES,
): ReturnType<typeof environmentApproval> =>
  environmentApproval({
    requestId: 'req-test-only-1',
    fields,
    files: Object.entries(files).map(([path, content]) => ({
      path,
      content,
      sha256: createHash('sha256').update(content).digest('hex'),
    })),
    requestedBy: 'user-test-only-1',
  });
const APPROVAL = approvalFor();
const PREPARED = { approval: APPROVAL };

const BEFORE = {
  name: 'Web',
  description: '',
  repoUrl: 'https://github.com/acme/web.git',
  steps: [{ type: 'run', label: 'setup', cmd: 'npm ci' }],
};
const EDIT: SandboxProfileEdit = {
  key: 'web',
  baseHash: 'cd'.repeat(32),
  config: {
    ...BEFORE,
    name: 'Web app',
    steps: [...BEFORE.steps, { type: 'services', cmd: 'pg_ctl start' }],
    auxRepos: [
      {
        name: 'api',
        url: 'https://github.com/acme/api.git',
        defaultBranch: 'main',
        workDir: '/workspace/api',
        access: 'r',
      },
    ],
  },
  requestedBy: 'user-test-only-1',
  orgTokens: { [ORG]: HASH },
};
/** A change of a profile as the screen shows it. `change` is of the request, `inEdit` of its edit. */
const shownEdit = (
  change: Record<string, unknown> = {},
  inEdit: Record<string, unknown> = {},
): Detail =>
  shownRequest({
    kind: 'profile-edit',
    name: 'web',
    orgTokens: { [ORG]: HASH },
    fields: {},
    preview: null,
    edit: { proposal: EDIT, before: BEFORE, workspaceId: 'ws-test-only', problems: [], ...inEdit },
    ...change,
  });
/** The whole request, as the screen shows it, with another change of the profile in it, prepared just so. */
const otherEdit = (proposal: Record<string, unknown>, rest: Record<string, unknown> = {}): Detail =>
  shownEdit({ ...rest }, { proposal: { ...EDIT, ...proposal } });

/** Approving what is shown is refused, and the admin is never asked for their passkey. */
async function refusedWithoutPasskey(
  shown: Detail,
  prepared: unknown,
  what: string,
  words = SANDBOX_REQUEST_CHANGED_TEXT,
): Promise<void> {
  sent.length = 0;
  device.passkeys.length = 0;
  answers.byPath[APPROVAL_PATH] = prepared;
  const outcome = await approveSandboxEnvironmentRequest('admin', shown).then(
    () => 'approved',
    (error: Error) => error.message,
  );
  expect(outcome, what).toContain(words);
  // at most the passkey for the org's list of git tokens, which preparing it reads; never the approval's
  expect(
    device.passkeys.filter(([action]) => action !== 'sandbox-org-tokens-list'),
    what,
  ).toEqual([]);
  expect(device.passkeys.length, what).toBeLessThanOrEqual(1);
  expect(
    sent.filter(call => call.path.endsWith('/approve')),
    what,
  ).toEqual([]);
}

const ID = '0b9f3a52-1111-4222-8333-444455556666';
type Choices = import('./sandboxEnvironmentRequestsService').SandboxOrgChoices;
type Checked = import('./sandboxEnvironmentRequestsService').CheckedSandboxOrgs;
const CHOICES: Choices = {
  requestId: ID,
  clawOrg: 'org-1',
  orgs: [
    { org: 'git.example.net/acme', state: 'has-token' },
    { org: 'github.com/acme', state: 'missing' },
  ],
  refused: [],
  offDisk: [],
  emptyDisk: null,
};
/** The form's check of its one repository: its git orgs as CHOICES has them. */
const CHECKED: Checked = { ...CHOICES, repos: ['https://github.com/acme/web.git'] };
/** The passkey for one read of the org's list of git tokens, for the Claw org of CHOICES. */
const LIST: [string, string] = ['sandbox-org-tokens-list', 'org-1'];
const LIST_HEADER = { 'x-claw-org-tokens-passkey': 'TEST-ONLY-list:org-1' };
/** TEST ONLY: shaped like a fine-grained GitHub token, made up here. */
const TOKEN = `github_pat_${'TESTONLY'.repeat(4)}`;
const REPOS = [{ url: 'https://github.com/acme/web.git', branch: 'main' }];
const omitAccess = ({
  access: _gone,
  ...entry
}: Record<string, unknown>): Record<string, unknown> => entry;

describe('sandbox environment requests in the dashboard service', () => {
  beforeEach(() => {
    sent.length = 0;
    device.passkeys.length = 0;
    device.sealed.length = 0;
    device.asked.length = 0;
    device.cancel = false;
    device.skip = 0;
    answers.byPath = {
      [`${REQUESTS}/orgs`]: CHOICES,
      [APPROVAL_PATH]: PREPARED,
    };
  });

  /** A request's fields, as the form gives them: without the tokens, which claw-auth adds. */
  const { orgTokens: _withIt, ...typedFields } = FIELDS;
  const fields = typedFields as Fields;

  it('sends the fields, signed, and no token when every git org has one', async () => {
    await submitSandboxEnvironmentRequest(
      'asker',
      fields,
      { 'github.com/acme': TOKEN },
      { ...CHECKED, orgs: [{ org: 'github.com/acme', state: 'has-token' }] },
    );
    const hash = await environmentAskHash({ requestId: ID, fields });
    // the id and the Claw org are asked for with no address, which reads no list; claw-auth reads it with the passkey
    expect(
      sent.map(call => [call.path, JSON.parse(call.init.body!) as unknown, call.init.headers]),
    ).toEqual([
      [`${REQUESTS}/orgs`, { repos: [], forEdit: false }, {}],
      [
        REQUESTS,
        { fields, requestId: ID, ask: { hash, deviceSignature: 'TEST-ONLY-ask' } },
        LIST_HEADER,
      ],
    ]);
    expect(device.passkeys).toEqual([LIST]);
    expect(device.asked).toEqual([{ environment: 'acme-web', requestId: ID, hash }]);
    // a token typed for an org that has one by now never leaves the form
    expect(device.sealed).toEqual([]);
  });

  it('encrypts the token of each org that has none, for this request and org, signs its box with the rest, and sends only the box', async () => {
    await submitSandboxEnvironmentRequest(
      'asker',
      fields,
      { 'github.com/acme': ` ${TOKEN} ` },
      CHECKED,
    );
    expect(device.sealed).toEqual([
      {
        kid: '7',
        typed: {
          path: `sandbox-org-token/acme-web/${ID}/github.com/acme`,
          clawOrg: 'org-1',
          org: 'github.com/acme',
          token: TOKEN,
        },
      },
    ]);
    const boxHash = createHash('sha256').update('TEST-ONLY-box-1').digest('hex');
    const hash = await environmentAskHash({
      requestId: ID,
      fields: { ...fields, orgTokens: { 'github.com/acme': boxHash } },
    });
    expect(JSON.parse(sent[1]!.init.body!)).toEqual({
      fields,
      requestId: ID,
      ask: { hash, deviceSignature: 'TEST-ONLY-ask' },
      orgTokens: [{ org: 'github.com/acme', box: 'TEST-ONLY-box-1', deviceSignature: 's' }],
    });
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
  });

  it('signs and sends nothing for fields a request can not have', async () => {
    const odd: Array<[Record<string, unknown>, string]> = [
      [{ network: 'all' }, 'network'],
      [{ token: 'TEST-ONLY' }, 'token'],
      [
        { repos: [{ url: 'https://me:pw@github.com/acme/web.git', branch: 'main', access: 'r' }] },
        'repos.0.url: carries a login',
      ],
      // a repository's access is always given, and is one of the two
      [{ repos: [{ url: 'https://github.com/acme/web.git', branch: 'main' }] }, 'repos'],
      [
        { repos: [{ url: 'https://github.com/acme/web.git', branch: 'main', access: 'w' }] },
        'repos',
      ],
    ];
    for (const [change, named] of odd)
      await expect(
        submitSandboxEnvironmentRequest(
          'asker',
          { ...fields, ...change } as Fields,
          {},
          {
            ...CHECKED,
            orgs: [],
          },
        ),
      ).rejects.toThrow(named);
    expect([device.asked, sent.filter(call => call.path === REQUESTS)]).toEqual([[], []]);
  });

  it('sends nothing without a token an org needs, or with one its host does not take, and never repeats it', async () => {
    await expect(submitSandboxEnvironmentRequest('asker', fields, {}, CHECKED)).rejects.toThrow(
      'github.com/acme needs a git token.',
    );
    const classic = `ghp_${'TESTONLY'.repeat(4)}`;
    const refused = await submitSandboxEnvironmentRequest(
      'asker',
      fields,
      { 'github.com/acme': classic },
      CHECKED,
    ).catch((error: Error) => error.message);
    expect(refused).toContain('fine-grained GitHub token');
    expect(refused).not.toContain(classic);
    expect([sent.map(call => call.path), device.sealed, device.asked, device.passkeys]).toEqual([
      [`${REQUESTS}/orgs`, `${REQUESTS}/orgs`],
      [],
      [],
      [],
    ]);
    expect(sandboxOrgTokenProblem('git.example.net/acme', 'TESTONLY'.repeat(3))).toBeNull();
    expect(sandboxOrgTokenProblem('git.example.net/acme', 'short')).toContain('Bitbucket');
  });

  it('asks a Bitbucket project for its own project token only where one is typed for it', () => {
    const github = orgTokenText(['github.com/acme']);
    const bitbucket = orgTokenText(['git.example.net/acme']);
    expect(github).toContain('For a GitHub org');
    expect(github).not.toContain('Bitbucket project:');
    expect(bitbucket).not.toContain('For a GitHub org');
    for (const words of [
      'HTTP access token of exactly that one project',
      'never a personal token',
      'read permission, or write if',
      'an expiry date',
      'Nothing here can tell a project token from a personal one',
    ]) {
      expect(bitbucket).toContain(words);
    }
    const both = orgTokenText(['github.com/acme', 'git.example.net/acme']);
    expect([both.includes('For a GitHub org'), both.includes('For a Bitbucket project')]).toEqual([
      true,
      true,
    ]);
  });

  it('asks for an org to get a new token with a request of its own, sealed for no environment', async () => {
    await replaceSandboxOrgToken('asker', 'github.com/acme', TOKEN);
    expect(device.sealed[0]!.typed).toEqual({
      path: `sandbox-org-token/-/${ID}/github.com/acme`,
      clawOrg: 'org-1',
      org: 'github.com/acme',
      token: TOKEN,
    });
    expect([sent[1]!.path, JSON.parse(sent[1]!.init.body!), sent[1]!.init.headers]).toEqual([
      `${REQUESTS}/org-tokens/replace`,
      {
        org: 'github.com/acme',
        requestId: ID,
        box: 'TEST-ONLY-box-1',
        deviceSignature: 's',
      },
      // claw-auth reads the org's list of git tokens, to see the org has one
      LIST_HEADER,
    ]);
    expect([JSON.stringify(sent).includes(TOKEN), device.passkeys]).toEqual([false, [LIST]]);
  });

  it('checks the repositories with the passkey for the org’s list of git tokens, only when an address names a git org', async () => {
    const checked = await checkSandboxOrgs('asker', [' https://github.com/acme/web.git ', ' ']);
    expect(checked).toEqual({ ...CHOICES, repos: ['https://github.com/acme/web.git'] });
    expect(
      sent.map(call => [call.path, JSON.parse(call.init.body!) as unknown, call.init.headers]),
    ).toEqual([
      [`${REQUESTS}/orgs`, { repos: [], forEdit: false }, {}],
      [
        `${REQUESTS}/orgs`,
        { repos: ['https://github.com/acme/web.git'], forEdit: false },
        LIST_HEADER,
      ],
    ]);
    expect(device.passkeys).toEqual([LIST]);
    // no git org in them: nothing to read, no passkey
    sent.length = 0;
    device.passkeys.length = 0;
    await checkSandboxOrgs('asker', ['not an address'], true);
    expect([
      sent.map(call => [JSON.parse(call.init.body!) as unknown, call.init.headers]),
      device.passkeys,
    ]).toEqual([[[{ repos: ['not an address'], forEdit: true }, {}]], []]);
    // a closed prompt: the list is not read
    sent.length = 0;
    device.cancel = true;
    await expect(checkSandboxOrgs('asker', [REPOS[0]!.url])).rejects.toThrow('passkey-cancelled');
    expect(sent.map(call => JSON.parse(call.init.body!) as unknown)).toEqual([
      { repos: [], forEdit: false },
    ]);
  });

  it('asks, as they are typed, why addresses that name no git org cannot be used: with no passkey, and only those addresses', async () => {
    const personal = 'https://git.example.net/scm/~someone/own.git';
    const refused = [{ url: personal, problem: 'the git gateway doesn’t serve git.example.net' }];
    answers.byPath[`${REQUESTS}/orgs`] = { ...CHOICES, refused };
    expect(
      await typedAddressRefusals(
        'asker',
        [' https://github.com/acme/web.git ', ` ${personal} `, ' ', 'not an address'],
        true,
      ),
    ).toEqual(refused);
    expect(
      sent.map(call => [call.path, JSON.parse(call.init.body!) as unknown, call.init.headers]),
    ).toEqual([[`${REQUESTS}/orgs`, { repos: [personal, 'not an address'], forEdit: true }, {}]]);
    expect(device.passkeys).toEqual([]);
    // every address names a git org, or none is typed: nothing is asked
    sent.length = 0;
    expect(await typedAddressRefusals('asker', ['https://github.com/acme/web.git', ' '])).toEqual(
      [],
    );
    expect([sent, device.passkeys]).toEqual([[], []]);
  });

  it('sends no request with addresses that were not checked, and none when the passkey at Send is cancelled', async () => {
    const unchecked: Array<[string, unknown]> = [
      ['no check', null],
      ['a check of other addresses', { ...CHECKED, repos: ['https://github.com/acme/api.git'] }],
      ['a check of none', { ...CHECKED, repos: [] }],
    ];
    for (const [what, checked] of unchecked) {
      await expect(
        submitSandboxEnvironmentRequest('asker', fields, {}, checked as typeof CHECKED),
        what,
      ).rejects.toThrow(CHECK_REPOSITORIES_TEXT);
    }
    expect([sent, device.passkeys, device.asked]).toEqual([[], [], []]);
    device.cancel = true;
    await expect(
      submitSandboxEnvironmentRequest('asker', fields, { 'github.com/acme': TOKEN }, CHECKED),
    ).rejects.toThrow('passkey-cancelled');
    expect([sent.map(call => call.path), device.passkeys]).toEqual([[`${REQUESTS}/orgs`], [LIST]]);
    expect(sandboxAdminActionErrorText(new Error('passkey-cancelled'), 'x')).toBe(
      PASSKEY_CANCELLED_TEXT,
    );
  });

  it('takes and sends no token in a dashboard built without the git gateway’s key', async () => {
    vi.resetModules();
    const { GIT_ORG_TOKEN_KEY } = gatewayKey;
    gatewayKey.GIT_ORG_TOKEN_KEY = null;
    try {
      const service = await import('./sandboxEnvironmentRequestsService');
      expect(service.canTypeOrgTokens).toBe(false);
      expect(service.sandboxOrgTokenProblem('github.com/acme', TOKEN)).toBe(
        service.NO_ORG_TOKEN_KEY_TEXT,
      );
      await expect(
        service.replaceSandboxOrgToken('asker', 'github.com/acme', TOKEN),
      ).rejects.toThrow(service.NO_ORG_TOKEN_KEY_TEXT);
      expect([device.sealed, sent.filter(call => call.path.endsWith('/replace'))]).toEqual([
        [],
        [],
      ]);
    } finally {
      gatewayKey.GIT_ORG_TOKEN_KEY = GIT_ORG_TOKEN_KEY;
      vi.resetModules();
    }
  });

  it("approves an org's new token with the passkey for that request, org and box, never one's own", async () => {
    const hash = 'ab'.repeat(32);
    const shown = shownRequest({
      kind: 'org-token',
      name: 'github.com/acme',
      orgTokens: { 'github.com/acme': hash },
      fields: { replaceOrgToken: 'github.com/acme', boxHash: hash },
      preview: null,
    });
    await approveSandboxEnvironmentRequest('admin', shown);
    const target = `req-test-only-1:github.com/acme:${hash}`;
    expect(device.passkeys).toEqual([['sandbox-org-token-replace', target]]);
    expect(sent).toEqual([
      {
        path: `${REQUESTS}/req-test-only-1/approve`,
        init: {
          userId: 'admin',
          method: 'POST',
          headers: {
            'x-claw-admin-passkey': `TEST-ONLY-passkey:sandbox-org-token-replace:${target}`,
          },
          body: '{}',
        },
      },
    ]);
    await expect(
      approveSandboxEnvironmentRequest('asker', {
        ...shown,
        requestedByYou: true,
      }),
    ).rejects.toThrow(OWN_SANDBOX_REQUEST_TEXT);
    // anything but one org's new token, as the screen shows it: no box, another org's, a second one, or more than that
    const odd: Record<string, unknown> = {
      'no box': { orgTokens: {} },
      'no orgTokens': { orgTokens: undefined },
      'a box hash that is none': { orgTokens: { 'github.com/acme': 'x' } },
      'a second org': { orgTokens: { 'github.com/acme': hash, 'github.com/other': hash } },
      'another org': { orgTokens: { 'github.com/other': hash } },
      'a name that is no org': { name: 'acme', orgTokens: { acme: hash } },
      'another box in the request': {
        fields: { replaceOrgToken: 'github.com/acme', boxHash: HASH.replace('ab', 'cd') },
      },
      'one more field': { fields: { ...shown.fields, more: 1 } },
      'a profile change beside it': { edit: shownEdit().edit },
      'files beside it': { preview: shownRequest().preview },
      'approved already': { alreadyApproved: true },
      'not saying whether it is approved': { alreadyApproved: undefined },
    };
    for (const [what, change] of Object.entries(odd)) {
      device.passkeys.length = 0;
      await expect(
        approveSandboxEnvironmentRequest('admin', { ...shown, ...(change as Partial<Detail>) }),
        what,
      ).rejects.toThrow(SANDBOX_REQUEST_CHANGED_TEXT);
      expect(device.passkeys, what).toEqual([]);
    }
  });

  it("copies an org's token for the gateway with the passkey for that org, as the file claw-auth names", async () => {
    answers.byPath[`${REQUESTS}/org-tokens/copy`] = {
      file: 'github.com.acme.kms',
      content: 'VEVTVCBPTkxZ',
    };
    const links: Array<{ href: string; download: string; clicked: number }> = [];
    const blobs: Blob[] = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const link = { href: '', download: '', clicked: 0, click: () => (link.clicked += 1) };
        links.push(link);
        return link;
      },
    });
    const url = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
      blobs.push(blob as Blob);
      return 'blob:test-only';
    });
    await copySandboxOrgTokenForGateway('admin', 'github.com/acme');
    url.mockRestore();
    vi.unstubAllGlobals();
    expect(device.passkeys).toEqual([['sandbox-org-token-copy', 'github.com/acme']]);
    expect(JSON.parse(sent[0]!.init.body!)).toEqual({ org: 'github.com/acme' });
    expect(links).toEqual([
      expect.objectContaining({
        href: 'blob:test-only',
        download: 'github.com.acme.kms',
        clicked: 1,
      }),
    ]);
    // the gateway reads the file's text as it is
    expect(await blobs[0]!.text()).toBe('VEVTVCBPTkxZ');
  });

  it('asks for the passkey for exactly what claw-auth will send the data plane, and sends back nothing but that', async () => {
    await approveSandboxEnvironmentRequest('admin', shownRequest());
    const target = await sandboxEnvApproveTarget(APPROVAL);
    expect(target).toMatch(/^req-test-only-1:[0-9a-f]{64}$/);
    // the first step reads no list and asks no passkey; the second reads the list, with a passkey of its own, then the approval's
    expect(device.passkeys).toEqual([LIST, ['sandbox-env-approve', target]]);
    expect(
      sent.map(call => [call.path, call.init.method, call.init.body, call.init.headers]),
    ).toEqual([
      [`${REQUESTS}/orgs`, 'POST', JSON.stringify({ repos: [], forEdit: false }), {}],
      [`${REQUESTS}/req-test-only-1/approval`, 'POST', '{}', undefined],
      [
        `${REQUESTS}/req-test-only-1/approve`,
        'POST',
        '{}',
        {
          ...LIST_HEADER,
          'x-claw-admin-passkey': `TEST-ONLY-passkey:sandbox-env-approve:${target}`,
        },
      ],
    ]);
  });

  it("asks for the passkey for a read and write repository's branches exactly as they were shown, and never for other ones", async () => {
    const named = {
      ...FIELDS,
      repos: [{ ...FIELDS.repos[0]!, push: ['claw/*', 'dev'] }],
    } as EnvironmentFields;
    const approval = approvalFor(named);
    expect(approval.settings.repos).toEqual([
      { repo: 'github.com/acme/web', access: 'rw', push: ['claw/*', 'dev'] },
    ]);
    answers.byPath[APPROVAL_PATH] = { approval };
    await approveSandboxEnvironmentRequest('admin', shownRequest({ fields: named }));
    // the approval reads the org's list of git tokens with a passkey of its own, then the approval's
    expect(device.passkeys).toEqual([
      LIST,
      ['sandbox-env-approve', await sandboxEnvApproveTarget(approval)],
    ]);
    // claw-auth prepares other branches than the screen showed, or none
    await refusedWithoutPasskey(
      shownRequest({ fields: named }),
      { approval: approvalFor({ ...named, repos: [{ ...FIELDS.repos[0]!, push: ['dev'] }] }) },
      'other branches',
    );
    await refusedWithoutPasskey(shownRequest({ fields: named }), PREPARED, 'no branches');
    // a list the gateway never takes is no request the screen approves
    const main = { ...FIELDS, repos: [{ ...FIELDS.repos[0]!, push: ['main'] }] };
    await refusedWithoutPasskey(shownRequest({ fields: main }), PREPARED, 'main');
  });

  it('approves nothing whose git orgs were not read with the passkey, and reads none for one without', async () => {
    for (const shown of [
      shownRequest({ orgTokensUnread: true }),
      shownRequest({ orgTokensUnread: undefined }),
      shownEdit({ orgTokensUnread: true }),
    ]) {
      await expect(approveSandboxEnvironmentRequest('admin', shown)).rejects.toThrow(
        READ_ORG_TOKENS_FIRST_TEXT,
      );
    }
    expect([device.passkeys, sent]).toEqual([[], []]);
    // read: one detail, with the passkey for the list
    answers.byPath[`${REQUESTS}/req-test-only-1`] = shownRequest();
    expect(await readSandboxRequestOrgTokens('admin', 'req-test-only-1')).toEqual(shownRequest());
    expect([device.passkeys, sent.map(call => [call.path, call.init.headers])]).toEqual([
      [LIST],
      [
        [`${REQUESTS}/orgs`, {}],
        [`${REQUESTS}/req-test-only-1`, LIST_HEADER],
      ],
    ]);
  });

  it('sends no approval when one of its passkey prompts is cancelled', async () => {
    for (const skip of [0, 1]) {
      sent.length = 0;
      device.passkeys.length = 0;
      device.cancel = true;
      device.skip = skip;
      await expect(approveSandboxEnvironmentRequest('admin', shownRequest())).rejects.toThrow(
        'passkey-cancelled',
      );
      expect(device.passkeys.length, `prompt ${skip + 1}`).toBe(skip + 1);
      expect(
        sent.map(call => call.path),
        `prompt ${skip + 1}`,
      ).toEqual([`${REQUESTS}/orgs`, APPROVAL_PATH]);
    }
  });

  it('gets the target claw-auth and the data plane get, for the shared case', async () => {
    expect(await sandboxEnvApproveTarget(SANDBOX_ENV_APPROVE_TARGET_CASE.approval)).toBe(
      SANDBOX_ENV_APPROVE_TARGET_CASE.target,
    );
  });

  it('approves only what was on the screen: anything else stops before the passkey', async () => {
    // the open row is what counts: nothing of it is read again
    await approveSandboxEnvironmentRequest('admin', shownRequest());
    expect(sent.map(call => call.path)).toEqual([
      `${REQUESTS}/orgs`,
      `${REQUESTS}/req-test-only-1/approval`,
      `${REQUESTS}/req-test-only-1/approve`,
    ]);
    const { settings, config, files } = APPROVAL;
    const record = config['approvedRequest'] as { fields: unknown; files: unknown[] };
    const aux = { name: 'x', url: 'https://github.com/acme/x.git', defaultBranch: 'main' };
    const settingsWith = (change: Record<string, unknown>): unknown => ({
      ...APPROVAL,
      settings: { ...settings, ...change },
    });
    const configWith = (change: Record<string, unknown>): unknown => ({
      ...APPROVAL,
      config: { ...config, ...change },
    });
    const filesWith = (change: Record<string, unknown>): unknown => ({
      ...APPROVAL,
      files: { ...files, ...change },
    });
    const other: Record<string, unknown> = {
      'another request': settingsWith({ requestId: 'req-2' }),
      'another name': settingsWith({ environment: 'other' }),
      'another workspace': settingsWith({ workspaceId: 'ws-2' }),
      'the package sites, shown as none': settingsWith({ network: 'package-sites' }),
      'one more repository': settingsWith({
        repos: [...settings.repos, { repo: 'github.com/acme/x', access: 'rw' }],
      }),
      'no repository': settingsWith({ repos: [] }),
      'another access': settingsWith({ repos: [{ ...settings.repos[0], access: 'r' }] }),
      'another box': settingsWith({ orgTokens: { [ORG]: 'ef'.repeat(32) } }),
      'a git token that was not shown': settingsWith({
        orgTokens: { ...settings.orgTokens, 'github.com/other': HASH },
      }),
      'a token left out': settingsWith({ orgTokens: undefined }),
      'a setting nobody knows': settingsWith({ more: true }),
      'another requester': { ...APPROVAL, requestedBy: 'someone-else' },
      'a member nobody knows': { ...APPROVAL, more: true },
      'one more boot step': configWith({
        steps: [...(config['steps'] as unknown[]), { type: 'services', cmd: 'true' }],
      }),
      'another repository to clone': configWith({ repoUrl: aux.url }),
      'another branch': configWith({ defaultBranch: 'dev' }),
      'a repository beside it': configWith({ auxRepos: [{ ...aux, workDir: '/workspace/x' }] }),
      'another template': configWith({ template: 'other-workspace-template' }),
      'another folder': configWith({ workDir: '/workspace/x' }),
      'another session timeout': configWith({ sessionTimeoutMs: 1 }),
      'no idle timeout': configWith({ idleTimeoutMs: undefined }),
      'another port': configWith({ ports: { web: 3001 } }),
      'a profile field nobody knows': configWith({ hooks: ['x'] }),
      'other settings': configWith({
        approvedRequest: { ...record, fields: { ...FIELDS, warmCount: 2 } },
      }),
      'another record of the files': configWith({ approvedRequest: { ...record, files: [] } }),
      'no record': configWith({ approvedRequest: undefined }),
      'one more file': filesWith({ 'extra.yaml': 'kind: x\n' }),
      'a file less': { ...APPROVAL, files: { [BUILDER]: BUILDER_TEXT } },
      'a changed file': filesWith({ 'acme-web/proxy.yaml': 'port: 1\n' }),
      'a changed builder': filesWith({ [BUILDER]: `${BUILDER_TEXT}# and more\n` }),
      'a file under another name': filesWith({
        [BUILDER]: undefined,
        'acme-web/Job.other.yaml': BUILDER_TEXT,
      }),
    };
    for (const [what, approval] of Object.entries(other)) {
      await refusedWithoutPasskey(shownRequest(), { approval }, what);
    }
    const answered: Record<string, unknown> = {
      'a change of a profile': { edit: EDIT },
      'a change of a profile beside it': { approval: APPROVAL, edit: EDIT },
      'something else beside it': { approval: APPROVAL, more: 1 },
      'an answer that names nothing': {},
      'an answer that is nothing': null,
      'an answer that is no object': 'ok',
      'that it was approved, and more': { approved: { id: 'x' }, approval: APPROVAL },
      'that it was approved, which the screen did not say': { approved: { id: 'x' } },
    };
    for (const [what, prepared] of Object.entries(answered)) {
      await refusedWithoutPasskey(shownRequest(), prepared, what);
    }
  });

  describe('a claw-auth that shows one thing and prepares another', () => {
    const hostile = {
      ...EDIT,
      config: { ...BEFORE, steps: [{ type: 'run', label: 'x', cmd: 'TEST ONLY hostile step' }] },
    };

    it('says "approved already" and prepares a change or an environment', async () => {
      const approved = { alreadyApproved: true };
      for (const [what, shown] of [
        ['a profile edit', shownEdit(approved)],
        ['a profile edit, with nothing of it shown', shownEdit({ ...approved, edit: null })],
        ['an environment', shownRequest(approved)],
        ['an environment, with no files shown', shownRequest({ ...approved, preview: null })],
      ] as const) {
        await refusedWithoutPasskey(shown, { edit: hostile }, `${what}: a hostile edit`);
        await refusedWithoutPasskey(shown, { edit: EDIT }, `${what}: the edit`);
        await refusedWithoutPasskey(shown, PREPARED, `${what}: an environment`);
        await refusedWithoutPasskey(
          shown,
          { approved: { id: 'x' }, edit: hostile },
          `${what}: both`,
        );
      }
    });

    it('leaves out the profile as it is now, and says nothing is wrong', async () => {
      for (const before of [null, undefined, 'x', [], 1]) {
        const shown = shownEdit({}, { before, proposal: hostile });
        const words = before ? SANDBOX_REQUEST_CHANGED_TEXT : 'can no longer be approved';
        await refusedWithoutPasskey(shown, { edit: hostile }, JSON.stringify(before), words);
      }
    });

    it('adds a repository and a boot step the screen does not draw', async () => {
      const approval = {
        ...APPROVAL,
        settings: {
          ...APPROVAL.settings,
          repos: [...APPROVAL.settings.repos, { repo: 'github.com/acme/secret', access: 'rw' }],
        },
        config: {
          ...APPROVAL.config,
          auxRepos: [
            {
              name: 'secret',
              url: 'https://github.com/acme/secret.git',
              defaultBranch: 'main',
              workDir: '/workspace/secret',
            },
          ],
          steps: [
            ...(APPROVAL.config['steps'] as unknown[]),
            { type: 'run', label: 'x', cmd: 'TEST ONLY hostile step' },
          ],
        },
      };
      await refusedWithoutPasskey(shownRequest(), { approval }, 'the extra repository and step');
    });

    it('sends details the screen can not draw all of, and prepares just those', async () => {
      const { orgTokens: _none, ...noToken } = FIELDS;
      const fieldsShown = (fields: unknown, rest: Record<string, unknown> = {}): Detail =>
        shownRequest({ fields, ...rest });
      const files = (entries: unknown[]): Detail =>
        shownRequest({
          preview: { ok: true, fingerprint: 'f', files: entries, offDisk: [], emptyDisk: null },
        });
      const one = { path: BUILDER, content: BUILDER_TEXT, sha256: '' };
      const odd: Record<string, Detail> = {
        'a field the screen does not know': fieldsShown({ ...FIELDS, hooks: 'x' }),
        'a member of a step it does not know': fieldsShown({
          ...FIELDS,
          steps: [{ type: 'services', cmd: 'x', healthCheck: { cmd: 'y' } }],
        }),
        'a text with a hidden character': fieldsShown({ ...FIELDS, description: 'a\u200db' }),
        'two files under one path': files([one, { ...one, content: 'kind: Other\n' }]),
        'a file with a hidden character': files([{ ...one, content: 'a\u{e0041}\n' }]),
        'another kind': shownRequest({ kind: 'org-token-2' }),
        'the kind of a profile edit': shownRequest({
          kind: 'profile-edit',
          edit: shownEdit().edit,
        }),
        'a profile edit beside it': shownRequest({ edit: shownEdit().edit }),
        'not saying whether it is approved': shownRequest({ alreadyApproved: undefined }),
        'another name above': shownRequest({ name: 'other' }),
        'another workspace above': shownRequest({ workspaceId: 'ws-2' }),
        'no orgs': shownRequest({ orgs: [] }),
        'nothing of orgs': shownRequest({ orgs: null }),
        'an org with a token of its own, though one comes': shownRequest({
          orgs: [{ org: ORG, state: 'has-token' }],
        }),
        'one more org': shownRequest({
          orgs: [...NEW_TOKEN, { org: 'a.example/b', state: 'unknown' }],
        }),
        'a token the screen gets no word of': shownRequest({ orgTokens: {} }),
        'a token that does not come': fieldsShown(noToken),
        'a token for an org of no repository': fieldsShown(
          { ...FIELDS, orgTokens: { ...FIELDS.orgTokens, 'github.com/other': HASH } },
          { orgTokens: { ...FIELDS.orgTokens, 'github.com/other': HASH } },
        ),
      };
      for (const [what, shown] of Object.entries(odd)) {
        // claw-auth prepares what it likes: here, what the shown fields give where that can be made at all
        let approval: unknown = APPROVAL;
        try {
          approval = approvalFor(shown.fields);
        } catch {
          // no such approval: the honest one, then
        }
        await refusedWithoutPasskey(shown, { approval }, what);
      }
    });

    it('sends a change of a profile the screen can not draw all of, and prepares just that', async () => {
      const proposal = EDIT as unknown as Record<string, unknown>;
      const odd: Record<string, Detail> = {
        'a field no change has': otherEdit({ config: { ...EDIT.config, template: 'x' } }),
        'a text with a hidden character': otherEdit({
          config: { ...EDIT.config, name: 'a\u00adb' },
        }),
        'a step with a hidden character': otherEdit({
          config: { ...EDIT.config, steps: [...BEFORE.steps, { type: 'run', cmd: 'a\u3164' }] },
        }),
        'a repository with a member nobody knows': otherEdit({
          config: {
            ...EDIT.config,
            auxRepos: [{ ...(EDIT.config['auxRepos'] as object[])[0], hook: 'x' }],
          },
        }),
        'an added repository without its access': otherEdit({
          config: {
            ...EDIT.config,
            auxRepos: [omitAccess((EDIT.config['auxRepos'] as Array<Record<string, unknown>>)[0]!)],
          },
        }),
        'a member nobody knows': otherEdit({ ...proposal, hook: 'x' }),
        'another profile': otherEdit({ key: 'other' }),
        'another requester': otherEdit({ requestedBy: 'someone-else' }),
        'another box': otherEdit({ orgTokens: { [ORG]: 'ef'.repeat(32) } }),
        'no change at all': otherEdit(
          { config: BEFORE, orgTokens: undefined },
          { orgTokens: {}, orgs: [] },
        ),
        'a workspace': otherEdit({ workspaceId: 'ws-2' }),
        'the kind of an environment': shownEdit({
          kind: 'environment',
          preview: shownRequest().preview,
        }),
        'files beside it': shownEdit({ preview: shownRequest().preview }),
        'no orgs': shownEdit({ orgs: [] }),
        'an org with a token of its own, though one comes': shownEdit({
          orgs: [{ org: ORG, state: 'has-token' }],
        }),
        'not saying whether it is approved': shownEdit({ alreadyApproved: undefined }),
      };
      for (const [what, shown] of Object.entries(odd)) {
        await refusedWithoutPasskey(shown, { edit: shown.edit?.proposal }, what);
      }
    });

    it('prepares another change of the profile than the one shown', async () => {
      const others: Record<string, unknown> = {
        'another config': { edit: hostile },
        'one more member': { edit: { ...EDIT, hook: 'x' } },
        'another stored profile': { edit: { ...EDIT, baseHash: 'ef'.repeat(32) } },
        'the added repository read and write, shown read only': {
          edit: {
            ...EDIT,
            config: {
              ...EDIT.config,
              auxRepos: [{ ...(EDIT.config['auxRepos'] as object[])[0], access: 'rw' }],
            },
          },
        },
        'a workspace': { edit: { ...EDIT, workspaceId: 'ws-2' } },
        'an environment': PREPARED,
        'an environment beside it': { edit: EDIT, approval: APPROVAL },
      };
      for (const [what, prepared] of Object.entries(others)) {
        await refusedWithoutPasskey(shownEdit(), prepared, what);
      }
    });
  });

  it('still approves what is shown in full: an environment with or without a token, and a change of a profile', async () => {
    const approves = async (shown: Detail, prepared: unknown, passkey: unknown): Promise<void> => {
      device.passkeys.length = 0;
      answers.byPath[APPROVAL_PATH] = prepared;
      await approveSandboxEnvironmentRequest('admin', shown);
      expect(device.passkeys).toEqual([LIST, passkey]);
    };
    const { orgTokens: _o, sessionTimeoutMs: _s, idleTimeoutMs: _i, ...fewer } = FIELDS;
    const approval = approvalFor(fewer);
    await approves(
      shownRequest({ fields: fewer, orgTokens: {}, orgs: [{ org: ORG, state: 'has-token' }] }),
      { approval },
      ['sandbox-env-approve', await sandboxEnvApproveTarget(approval)],
    );
    const target = (edit: SandboxProfileEdit): Promise<string> =>
      sandboxProfileEditTarget('req-test-only-1', edit);
    await approves(shownEdit(), { edit: EDIT }, ['sandbox-profile-edit', await target(EDIT)]);
  });

  it('finishes a request that was approved already, with no passkey', async () => {
    const approved = { id: 'req-test-only-1', status: 'approved' };
    answers.byPath[APPROVAL_PATH] = { approved };
    for (const shown of [
      shownRequest({ alreadyApproved: true }),
      shownEdit({ alreadyApproved: true }),
    ]) {
      sent.length = 0;
      expect(await approveSandboxEnvironmentRequest('admin', shown)).toEqual(approved);
      expect([device.passkeys, sent.map(call => call.path)]).toEqual([[], [APPROVAL_PATH]]);
    }
  });

  it('asks for no passkey, and sends nothing, for a request that can no longer be approved', async () => {
    const closed = [
      shownRequest({ preview: null }),
      shownRequest({ preview: { ok: false, problems: ['x'] } }),
      shownEdit({}, { before: null }),
      shownEdit({}, { proposal: null }),
      shownEdit({}, { problems: ['x'] }),
      shownEdit({}, { problems: 'none' }),
    ];
    for (const shown of closed) {
      sent.length = 0;
      await expect(approveSandboxEnvironmentRequest('admin', shown)).rejects.toThrow(
        'can no longer be approved',
      );
      expect([device.passkeys, sent]).toEqual([[], []]);
    }
  });

  it('asks for no passkey, and sends no approval, for a request the signed-in admin asked for', async () => {
    // an answer without the flag counts as theirs
    for (const requestedByYou of [true, undefined]) {
      sent.length = 0;
      await expect(
        approveSandboxEnvironmentRequest('asker', {
          ...shownRequest(),
          requestedByYou,
        } as unknown as Detail),
      ).rejects.toThrow(OWN_SANDBOX_REQUEST_TEXT);
      expect([device.passkeys, sent]).toEqual([[], []]);
    }
  });

  it('says why an action was refused: a passkey reason in plain words, a coded refusal as claw-auth worded it', () => {
    const text = (error: unknown): string => sandboxAdminActionErrorText(error, 'Approve failed');
    expect(text(new ClawApiError(403, 'admin-passkey-required'))).toBe(
      'Confirm with your passkey to do this.',
    );
    const refused = 'approval: the passkey was for something else (challenge-wrong-action)';
    expect(text(new ClawApiError(403, refused, 'challenge-wrong-action'))).toBe(refused);
    expect(text(new ClawApiError(403, 'Forbidden'))).toBe('You don’t have permission to do that');
    expect(text('odd')).toBe('Approve failed');
  });

  it('lets the person who asked reject (withdraw) their own request, with their passkey for exactly it', async () => {
    sent.length = 0;
    device.passkeys.length = 0;
    await rejectSandboxEnvironmentRequest('asker', 'req-own', 'not needed');
    expect(device.passkeys).toEqual([['sandbox-env-reject', 'req-own']]);
    expect(
      sent.map(call => [call.path, call.init.method, call.init.headers, call.init.body]),
    ).toEqual([
      [
        '/admin/sandbox-environment-requests/req-own/reject',
        'POST',
        { 'x-claw-admin-passkey': 'TEST-ONLY-passkey:sandbox-env-reject:req-own' },
        JSON.stringify({ note: 'not needed' }),
      ],
    ]);
  });

  it('sends no rejection when the passkey prompt is cancelled', async () => {
    sent.length = 0;
    device.passkeys.length = 0;
    device.cancel = true;
    try {
      await expect(rejectSandboxEnvironmentRequest('admin', 'req-1')).rejects.toThrow(
        'passkey-cancelled',
      );
    } finally {
      device.cancel = false;
    }
    expect([device.passkeys, sent]).toEqual([[['sandbox-env-reject', 'req-1']], []]);
  });

  it('asks for sandbox-env-download on the request id before downloading', async () => {
    await downloadSandboxEnvironmentFiles('admin', { id: 'req-1', name: 'acme-web' }).catch(
      () => undefined,
    );
    expect(device.passkeys).toEqual([['sandbox-env-download', 'req-1']]);
  });
});
