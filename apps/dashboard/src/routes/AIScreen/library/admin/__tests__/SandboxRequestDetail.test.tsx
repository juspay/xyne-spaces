import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// the test run turns JSX into React.createElement, and the component has no React of its own in scope
vi.stubGlobal('React', React);
vi.mock('@/components/ui/Badge', () => ({ Badge: () => null }));
vi.mock('@/components/ui/Button', () => ({
  Button: ({ children }: { children?: React.ReactNode }) => <button>{children}</button>,
}));
vi.mock('@/services/claw/clawRequest', () => ({
  clawErrorText: () => '',
  clawApiRequest: () => Promise.reject(new Error('TEST ONLY: no call here')),
}));
// the service itself, so that what is drawn and what may be approved come from the same code
vi.mock('@/services/claw/sandboxEnvironmentRequestsService', async () => {
  vi.doMock('../../../../../services/claw/clawRequest', () => ({
    CLAW_API_BASE: '/claw',
    ClawApiError: class extends Error {},
    clawErrorText: () => '',
    clawApiRequest: () => Promise.reject(new Error('TEST ONLY: no call here')),
  }));
  vi.doMock('../../../../../services/claw/clawDevice', () => ({}));
  vi.doMock('../../../../../services/claw/gitOrgTokenKey', () => ({ GIT_ORG_TOKEN_KEY: null }));
  return import('../../../../../services/claw/sandboxEnvironmentRequestsService');
});

import { environmentRequest } from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/environment-approval';
import { editedConfig } from '../../../../../../../../packages/xyne-claw-shared/src/sandbox-env/profile-changes';
import { SandboxRequestDetail } from '../components/SandboxRequestDetail';
import { sandboxEnvironmentRequestKey } from '../hooks/adminQueryKeys';

const ORG = 'github.com/acme';
const HASH = 'ab'.repeat(32);

/**
 * The text of the page, its tags left out. React writes every < and > of a text or an attribute as
 * an entity, so each < of the page opens a tag and the next > closes it.
 */
const textOf = (page: string): string => {
  let text = '';
  let inTag = false;
  for (const char of page) {
    if (char === '<') inTag = true;
    else if (char === '>' && inTag) inTag = false;
    else if (!inTag) text += char;
  }
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
};

/**
 * What the approver sees of a request. `stored`: how the check of the stored profile ended, null while it runs.
 */
function drawn(detail: Record<string, unknown>, stored: boolean | null = true): string {
  const client = new QueryClient();
  client.setQueryData(sandboxEnvironmentRequestKey('req-1'), {
    id: 'req-1',
    name: 'acme-web',
    requestedBy: { id: 'asker-id', name: 'Asha Example', email: null },
    orgTokens: {},
    orgs: [],
    orgTokensUnread: false,
    edit: null,
    preview: null,
    alreadyApproved: false,
    warnings: null,
    ...detail,
  });
  const edit = detail['edit'] as { before?: unknown; proposal?: { baseHash: string } } | undefined;
  if (stored !== null && edit?.before) {
    client.setQueryData(
      [...sandboxEnvironmentRequestKey('req-1'), 'stored', edit.proposal?.baseHash, edit.before],
      stored,
    );
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <SandboxRequestDetail userId='admin' requestId='req-1' onShown={() => {}} />
    </QueryClientProvider>,
  );
}

const warnings = {
  isNew: null,
  requester: { place: null, otherPending: 0, approvedBefore: 0 },
  workspace: null,
};
const steps = Array.from({ length: 40 }, (_, index) => ({
  type: 'run',
  label: `step-${index + 1};`,
  cmd: 'true',
}));
const fields = {
  name: 'acme-web',
  displayName: 'Acme web',
  description: 'The web app.',
  workspaceId: 'ws_1',
  repos: [
    { url: 'https://github.com/acme/web.git', branch: 'main', access: 'rw' },
    { url: 'https://github.com/acme/lib.git', branch: 'v2', folder: 'common', access: 'r' },
  ],
  image: 'golden',
  prebuildDisk: true,
  diskSize: '60Gi',
  resources: 'standard',
  warmCount: 1,
  ports: { web: 3000 },
  network: 'none',
  env: [{ name: 'APP_MODE', value: 'test' }],
  steps,
  extraBuildCommands: Array.from({ length: 40 }, (_, index) => `build-${index + 1};`).join('\n'),
};
const orgs = [{ org: ORG, state: 'has-token' }];
const environment = (
  change: Record<string, unknown> = {},
  rest: Record<string, unknown> = {},
): Record<string, unknown> => ({
  kind: 'environment',
  workspaceId: 'ws_1',
  fields: { ...fields, ...change },
  orgs,
  warnings,
  ...rest,
});
const before = { name: 'Web', steps: [] as unknown[] };
const edited = (
  config: Record<string, unknown>,
  inEdit: Record<string, unknown> = {},
  rest: Record<string, unknown> = {},
): Record<string, unknown> => ({
  kind: 'profile-edit',
  name: 'web',
  fields: {},
  edit: {
    proposal: { key: 'web', baseHash: '0'.repeat(64), config, requestedBy: 'asker-id' },
    before,
    workspaceId: 'ws_1',
    problems: [],
    ...inEdit,
  },
  warnings,
  ...rest,
});
const files = [{ path: 'acme-web/one.yaml', content: 'one\n'.repeat(200), sha256: '' }];
/** A box with an edge of its own: what is below it is out of sight, and on a Mac nothing says so. */
const HIDES = /max-h-|overflow-(?:auto|y-auto|hidden|scroll)|line-clamp|truncate/;

describe('what an approver reads before approving', () => {
  it.each([1, 8, 60])('draws every one of %i lines to check, as many as the title says', count => {
    const page = drawn(
      environment({
        steps: [],
        extraBuildCommands: Array.from(
          { length: count },
          (_, index) => `eval line-to-check-${index + 1};`,
        ).join('\n'),
      }),
    );
    expect(page).toContain(count === 1 ? 'Check this line' : `Check these ${count} lines`);
    // once in the list to check, once in the commands themselves
    expect(page.match(/line-to-check-\d+;/g)).toHaveLength(count * 2);
    expect(page).not.toMatch(HIDES);
  });

  it('hides no boot step, build command or line of a file below an edge, or in a closed row', () => {
    const preview = { ok: true, fingerprint: 'ab'.repeat(32), files, offDisk: [], emptyDisk: null };
    const page = drawn(environment({}, { preview }));
    expect(page.match(/step-\d+;/g)).toHaveLength(40);
    expect(page.match(/build-\d+;/g)).toHaveLength(40);
    expect(page.match(/one\n/g)).toHaveLength(200);
    expect(page).not.toMatch(HIDES);
    expect(page).toContain('<details open=""');
  });

  it("hides nothing of a profile's change", () => {
    const page = drawn(
      edited({ name: 'Web', steps: steps.map(step => ({ ...step, cmd: 'eval x' })) }),
    );
    expect(page).toContain('Check these 40 lines');
    expect(page.match(/step-\d+;/g)).toHaveLength(80);
    expect(page).not.toMatch(HIDES);
  });

  it('draws every setting of an environment, whoever asked and what it is called', () => {
    const page = textOf(
      drawn(environment({ sessionTimeoutMs: 5_400_000, idleTimeoutMs: 60_000, warmCount: 7 })),
    );
    for (const text of [
      'Profile id (names its template and files)acme-web',
      'Profile nameAcme web',
      'The web app.',
      'ws_1',
      'golden',
      '60Gi',
      'standard',
      '7 kept ready',
      'web 3000',
      'No websites',
      'https://github.com/acme/web.git @ main Read and write: its sandboxes can push to it',
      'https://github.com/acme/lib.git @ v2 → common · Read only',
      'APP_MODE=test',
      '90 minutes',
      '1 minute',
      ORG,
      'Asha Example',
      'asker-id',
      'req-1',
    ])
      expect(page).toContain(text);
    expect(page).not.toContain('Platform default');
    const unset = textOf(drawn(environment()));
    expect(unset.match(/Platform default/g)).toHaveLength(2);
    expect(unset).toMatch(
      /Session timeout[^:]*Platform default.*Idle timeout[^:]*Platform default/,
    );
    expect(textOf(drawn(environment({ idleTimeoutMs: 1 })))).toContain('1 ms');
  });

  it('marks each repository read only or read and write: an added one too, and one the profile has without a mark', () => {
    const added = (name: string, access: string): Record<string, unknown> => ({
      name,
      url: `https://github.com/acme/${name}.git`,
      defaultBranch: 'main',
      workDir: `/workspace/${name}`,
      access,
    });
    const kept = {
      name: 'lib',
      url: 'https://github.com/acme/lib.git',
      defaultBranch: 'main',
      workDir: '/workspace/lib',
    };
    const page = textOf(
      drawn(
        edited(
          { ...before, auxRepos: [kept, added('api', 'rw'), added('docs', 'r')] },
          { before: { ...before, auxRepos: [kept] } },
        ),
      ),
    );
    expect(page).toContain(
      'https://github.com/acme/api.git @ main → /workspace/api Read and write: its sandboxes can push to it',
    );
    expect(page).toContain('https://github.com/acme/docs.git @ main → /workspace/docs · Read only');
    expect(page.match(/acme\/lib\.git @ main → \/workspace\/lib(?! ·| Read)/g)).toHaveLength(2);
    // an access that is neither: drawn as it came
    expect(textOf(drawn(edited({ ...before, auxRepos: [added('api', 'w')] })))).toContain(
      '"access":"w"',
    );
  });

  it("draws each read and write repository's branches to push, or claw/* when none are named", () => {
    const page = textOf(
      drawn(
        environment({
          repos: [
            { ...fields.repos[0], push: ['dev', 'fix/*'] },
            { url: 'https://github.com/acme/docs.git', branch: 'main', access: 'rw' },
            fields.repos[1],
          ],
        }),
      ),
    );
    expect(page).toContain(
      'https://github.com/acme/web.git @ main Read and write: its sandboxes can push to it · branches: dev, fix/*',
    );
    expect(page).toContain(
      'https://github.com/acme/docs.git @ main Read and write: its sandboxes can push to it · branches: claw/* (default)',
    );
    expect(page).toContain('https://github.com/acme/lib.git @ v2 → common · Read only');
    expect(page).not.toMatch(/lib\.git @ v2 → common · Read only · branches/);
    expect(page).toContain(
      'Branches named in place of claw/*: https://github.com/acme/web.git: dev, fix/*',
    );
  });

  describe("a change of a repository's access and branches", () => {
    // an environment as its approval stored it: its record says what was approved
    const stored = environmentRequest({
      requestId: 'req-0',
      fields: {
        ...fields,
        steps: [],
        extraBuildCommands: '',
        repos: [
          { url: 'https://github.com/acme/web.git', branch: 'main', access: 'rw', push: ['dev'] },
          { url: 'https://github.com/acme/lib.git', branch: 'v2', folder: 'common', access: 'r' },
        ],
      },
    }).config as unknown as Record<string, unknown>;

    it('draws each repository it changes as it is now and as it will be, from the stored profile alone', () => {
      const config = editedConfig(stored, {
        repoAccess: [
          { repo: 'github.com/acme/web', access: 'r' },
          { repo: 'github.com/acme/lib', access: 'rw', push: ['claw/*', 'docs/*'] },
        ],
      });
      const page = textOf(drawn(edited(config, { before: stored })));
      expect(page).toContain('Access and branches to push');
      expect(page).toContain(
        'Nowgithub.com/acme/web Read and write: its sandboxes can push to it · branches: devAfter approvalgithub.com/acme/web · Read only',
      );
      expect(page).toContain(
        'Nowgithub.com/acme/lib · Read onlyAfter approvalgithub.com/acme/lib Read and write: its sandboxes can push to it · branches: claw/*, docs/*',
      );
      expect(page).toContain('never lets a sandbox push main, master, a release* branch or a tag');
      expect(page).toContain(
        'Changes what its sandboxes may push: github.com/acme/web (read and write, branches dev → read only); github.com/acme/lib (read only → read and write, branches claw/*, docs/*)',
      );
      expect(page).not.toContain('cannot be worked out here');
    });

    it("draws an added repository's branches with it", () => {
      const config = editedConfig(stored, {
        addRepos: [
          { url: 'https://github.com/acme/api.git', branch: 'main', access: 'rw', push: ['api/*'] },
        ],
      });
      const page = textOf(drawn(edited(config, { before: stored })));
      expect(page).toContain(
        'https://github.com/acme/api.git @ main → /workspace/api Read and write: its sandboxes can push to it · branches: api/*',
      );
    });

    it('says in red that it cannot be approved when the stored profile has no record of what was approved', () => {
      const { approvedRequest: _record, ...bare } = stored;
      const config = editedConfig(bare, {
        repoAccess: [{ repo: 'github.com/acme/web', access: 'r' }],
      });
      const page = textOf(drawn(edited(config, { before: bare })));
      expect(page).toContain(
        'What this change does to the access of its repositories cannot be worked out here, so it cannot be approved.',
      );
    });
  });

  it('draws the settings as they came when one is odd, missing or unknown, and says it cannot be approved', () => {
    const { steps: _gone, ...missing } = fields;
    for (const [change, text] of [
      [{ fields: { ...fields, hooks: 'secret-hook' } }, 'secret-hook'],
      [
        { fields: { ...fields, steps: [{ type: 'services', cmd: 'x', healthCheck: 'y-check' }] } },
        'y-check',
      ],
      [{ fields: missing }, 'steps: is missing'],
      [{ fields: { ...fields, ports: null } }, 'ports'],
      [{ fields: null }, 'null'],
    ] as const) {
      const page = textOf(drawn(environment({}, change)));
      expect(page).toContain(text);
      // in red below the box on top, whose last line names it too
      expect(page.slice(page.indexOf('Asked by'))).toContain(
        'This request cannot be approved as it stands',
      );
    }
  });

  it('writes a character nobody would see as its number', () => {
    const preview = {
      ok: true,
      fingerprint: 'f',
      files: [{ path: 'a\u200b.yaml', content: 'x\u{e0041}y', sha256: '' }],
    };
    const page = textOf(drawn(environment({ description: 'a\u00adb' }, { preview })));
    for (const text of ['a[U+00AD]b', 'a[U+200B].yaml', 'x[U+E0041]y'])
      expect(page).toContain(text);
    const renamed = textOf(drawn(edited({ ...before, name: 'We\u3164b' })));
    expect(renamed).toContain('We[U+3164]b');
    // a change of the name people and agents see
    expect(renamed).toContain('Profile nameNow');
  });

  it('gives no line of a value the look of another field, variable or step', () => {
    const page = textOf(
      drawn(
        environment({
          steps: [{ type: 'run', label: 'a', cmd: 'one\n     cwd: /fake\n2. services', cwd: '' }],
          env: [{ name: 'A', value: 'x\nB=y' }],
        }),
      ),
    );
    expect(page).toContain(
      'cmd: one\n     |      cwd: /fake\n     | 2. services\n     cwd: (empty)',
    );
    expect(page).toContain('A=x\n     | B=y');
  });

  it('says which repositories are not on the disk, and why: each sandbox clones them when it starts', () => {
    const offDisk = [
      { repo: 'git.example.net/acme/web', folder: 'web', reason: 'not-github' },
      { repo: 'github.com/acme/closed', folder: 'closed', reason: 'private' },
    ];
    const page = textOf(
      drawn(
        environment(
          {},
          { preview: { ok: true, fingerprint: 'f', files: [], offDisk, emptyDisk: null } },
        ),
      ),
    );
    expect(page).toContain('Not on the disk: each sandbox clones these when it starts');
    expect(page).toContain('git.example.net/acme/web → web · on git.example.net, not on GitHub');
    expect(page).toContain(
      'github.com/acme/closed → closed · private on GitHub, or no repository of that name',
    );
    expect(page).toContain('it clones only public GitHub repositories, with no login');
    // the git gateway gives a sandbox no git at all when its list mixes public and private repositories
    expect(page).toContain(
      'When the list of repositories mixes public and private ones, the git gateway gives its sandboxes no git at all, so keep all of them public or all of them private.',
    );
    // nothing to say when every repository is on the disk
    const none = textOf(
      drawn(
        environment(
          {},
          { preview: { ok: true, fingerprint: 'f', files: [], offDisk: [], emptyDisk: null } },
        ),
      ),
    );
    expect(none).not.toContain('Not on the disk');
    expect(none).not.toContain('The disk holds no repository');
  });

  it('says whether the environment has a pre-built disk, and with none says nothing of a disk and shows no build commands', () => {
    const offDisk = [{ repo: 'github.com/acme/closed', folder: 'closed', reason: 'private' }];
    const emptyDisk = 'TEST-ONLY: the disk holds no code.';
    const preview = { ok: true, fingerprint: 'f', files: [], offDisk, emptyDisk };
    const withDisk = textOf(drawn(environment({}, { preview })));
    expect(withDisk).toContain('Pre-built disk');
    expect(withDisk).toContain(
      'Yes, 60Gi: a builder clones the public GitHub repositories onto it',
    );
    expect(withDisk).toContain('Extra build commands');
    expect(withDisk).toContain('the disk holds the public GitHub ones');
    const { prebuildDisk: _p, diskSize: _d, extraBuildCommands: _e, ...noDisk } = fields;
    const page = textOf(drawn({ ...environment({}, { preview }), fields: noDisk }));
    expect(page).toContain(
      'No: no disk and no builder; each sandbox clones every repository when it starts, through the git gateway, and its install steps run there',
    );
    expect(page).toContain('each sandbox clones all of them');
    expect(page).not.toContain('60Gi');
    expect(page).not.toContain('Not on the disk');
    expect(page).not.toContain(emptyDisk);
    expect(page).not.toContain('Extra build commands');
  });

  it('says when no repository is on the disk: its disk is still made, with none on it', () => {
    const offDisk = [{ repo: 'github.com/acme/closed', folder: 'closed', reason: 'private' }];
    const emptyDisk =
      'No repository on this list is public on GitHub, so the builder puts no code on the disk.';
    const page = textOf(
      drawn(
        environment({}, { preview: { ok: true, fingerprint: 'f', files: [], offDisk, emptyDisk } }),
      ),
    );
    expect(page).toContain(`The disk holds no repository${emptyDisk}`);
    expect(page).toContain('Not on the disk: each sandbox clones these when it starts');
  });

  it('draws both files under one path, and all of a step whatever is in it', () => {
    const twice = ['first-text', 'second-text'].map(content => ({
      path: 'same.yaml',
      content,
      sha256: '',
    }));
    const page = textOf(
      drawn(
        environment(
          {},
          { preview: { ok: true, fingerprint: 'f', files: twice, offDisk: [], emptyDisk: null } },
        ),
      ),
    );
    expect(page).toContain('first-text');
    expect(page).toContain('second-text');
    const odd = [
      { type: 'run', cmd: '', packages: ['a b', 'c'], more: { deep: 1 } },
      'text',
      { type: 3 },
    ];
    const change = textOf(drawn(edited({ name: 'Web', steps: odd })));
    for (const text of [
      'cmd: (empty)',
      'packages: ["a b","c"]',
      'more: {"deep":1}',
      '2. "text"',
      'type: 3',
    ]) {
      expect(change).toContain(text);
    }
  });

  it('takes the git orgs and their new tokens from what is approved, not from the list beside it', () => {
    const orgTokens = { [ORG]: HASH };
    for (const listed of [[], null, orgs, [{ org: 'github.com/other', state: 'has-token' }]]) {
      const page = textOf(drawn(environment({ orgTokens }, { orgTokens, orgs: listed })));
      expect(page).toContain(`${ORG} · a new token comes with this request`);
      expect(page).toContain(HASH);
      expect(page).not.toContain('github.com/other');
    }
    const added = {
      name: 'x',
      url: 'https://github.com/else/x.git',
      defaultBranch: 'main',
      workDir: '/workspace/x',
      access: 'r',
    };
    const page = textOf(
      drawn(edited({ ...before, auxRepos: [added] }, {}, { orgTokens, orgs: [] })),
    );
    expect(page).toContain('github.com/else · could not see');
    expect(page).toContain(`${ORG} · a new token comes with this request`);
  });

  it('says what one sandbox does with the code of more git orgs: push only when one of their repositories is read and write', () => {
    const reads = 'One sandbox can read the code of all of them';
    const pushes = ', and push to those marked read and write';
    const meant = '. Check that this is meant.';
    const repo = (org: string, access: string): Record<string, unknown> => ({
      url: `https://github.com/${org}/web.git`,
      branch: 'main',
      access,
    });
    const added = (org: string, access: string): Record<string, unknown> => ({
      name: org,
      url: `https://github.com/${org}/${org}.git`,
      defaultBranch: 'main',
      workDir: `/workspace/${org}`,
      access,
    });
    for (const [access, says] of [
      ['r', `${reads}${meant}`],
      ['rw', `${reads}${pushes}${meant}`],
    ] as const) {
      const pages = [
        textOf(drawn(environment({ repos: [repo('acme', 'r'), repo('else', access)] }))),
        // a change: as the repositories it adds are
        textOf(drawn(edited({ ...before, auxRepos: [added('acme', 'r'), added('else', access)] }))),
      ];
      for (const page of pages) {
        expect(page).toContain('The repositories are in 2 git orgs');
        expect(page).toContain(says);
        expect(page.includes(pushes)).toBe(access === 'rw');
      }
    }
  });

  it('warns of a git org that is new for the organization: by its list, or by its own token that comes along', () => {
    const isNew = { isNew: { orgs: [ORG], image: false } };
    for (const [request, marked] of [
      [environment({}, { warnings: { ...warnings, ...isNew } }), true],
      // claw-auth says nothing is new, or gives no hints: the first token of an org says it all the same
      [environment({ orgTokens: { [ORG]: HASH } }, { orgTokens: { [ORG]: HASH } }), true],
      [
        environment({ orgTokens: { [ORG]: HASH } }, { orgTokens: { [ORG]: HASH }, warnings: null }),
        true,
      ],
      [environment({}, { warnings: { ...warnings, isNew: { orgs: [], image: false } } }), false],
    ] as const) {
      const page = textOf(drawn(request));
      expect(page.includes(`New for your organization: ${ORG}`)).toBe(marked);
      expect(page.includes('never another organization’s')).toBe(marked);
    }
  });

  it('asks for the passkey to show which git orgs already have a token, and says each is not shown yet', () => {
    const step = 'Confirm with your passkey to see which git orgs already have a token';
    const unknown = [{ org: ORG, state: 'unknown' }];
    const added = {
      name: 'x',
      url: `https://${ORG}/x.git`,
      defaultBranch: 'main',
      workDir: '/workspace/x',
      access: 'r',
    };
    for (const request of [
      environment({}, { orgs: unknown, orgTokensUnread: true }),
      edited({ ...before, auxRepos: [added] }, {}, { orgs: unknown, orgTokensUnread: true }),
    ]) {
      const page = textOf(drawn(request));
      expect(page).toContain(step);
      expect(page).toContain('Confirm with passkey');
      expect(page).toContain(`${ORG} · not shown yet: confirm with your passkey above`);
      expect(page).toContain('Which git orgs already have a token is not shown yet');
      expect(page).not.toContain('could not see whether');
    }
    // read: no step, and the orgs as the list has them
    const read = textOf(drawn(environment({}, { orgTokensUnread: false })));
    expect(read).not.toContain(step);
    expect(read).toContain(`${ORG} · your organization has a token`);
    // approved already, or no git org: nothing to read
    for (const rest of [
      { orgs: unknown, orgTokensUnread: true, alreadyApproved: true },
      { orgs: [], orgTokensUnread: true },
    ]) {
      expect(textOf(drawn(environment({}, rest)))).not.toContain(step);
    }
  });

  it('says that hints are missing, and still finds the commands to check itself', () => {
    const page = textOf(drawn(environment({ extraBuildCommands: 'eval x' }, { warnings: null })));
    expect(page).toContain('Some hints are missing');
    expect(page).toContain('Check this line');
    expect(page).toContain('asker-id');
    expect(textOf(drawn(edited({ ...before, name: 'x' }, {}, { warnings: null })))).toContain(
      'Some hints are missing',
    );
    expect(textOf(drawn(environment()))).toContain('what is new is not marked');
  });

  it('says that a change that cannot be shown cannot be approved', () => {
    for (const inEdit of [{ before: null }, { proposal: null }]) {
      expect(textOf(drawn(edited({ name: 'x' }, inEdit)))).toContain('cannot be shown');
    }
    expect(textOf(drawn({ ...edited({}), edit: null }))).toContain('cannot be shown');
  });

  it('draws the whole new profile when "Now" is not the stored one, with every step of it to check', () => {
    const now = { name: 'Web', steps: [{ type: 'run', label: 'a', cmd: 'eval hidden-in-now' }] };
    const change = edited({ ...now, name: 'x' }, { before: now });
    const page = textOf(drawn(change, false));
    expect(page).toContain('not exactly the stored profile');
    expect(page).toContain('Check this line');
    expect(page.match(/hidden-in-now/g)?.length).toBeGreaterThanOrEqual(2);
    expect(textOf(drawn(change, true))).not.toContain('hidden-in-now');
    const waiting = textOf(drawn(change, null));
    expect(waiting).toContain('Checking the stored profile');
    expect(waiting).not.toContain('After approval');
  });

  describe('the yellow box on top', () => {
    const BOX_END =
      'This box only lists warnings. What stops an approval is listed below in red, under "This request cannot be approved as it stands", or in the message you get when you approve.';
    /** The text of the box, which must come before anything else the request draws. */
    function boxOf(page: string): string {
      const end = page.indexOf(BOX_END);
      expect(end).toBeGreaterThan(-1);
      expect(end).toBeLessThan(page.indexOf('Asked by'));
      return page.slice(0, end);
    }
    const all = {
      isNew: { orgs: [ORG], image: true },
      requester: { place: { member: false, role: null }, otherPending: 2, approvedBefore: 0 },
      workspace: null,
    };
    const quiet = {
      isNew: { orgs: [], image: false },
      requester: { place: { member: true, role: 'ADMIN' }, otherPending: 0, approvedBefore: 3 },
      workspace: { name: 'Web' },
    };
    const readOnly = [{ url: 'https://github.com/acme/web.git', branch: 'main', access: 'r' }];

    it('lists every warning of a new environment in one place, before the details, and the marks below stay', () => {
      const page = textOf(
        drawn(
          environment(
            {
              repos: [
                { url: 'https://github.com/acme/web.git', branch: 'main', access: 'rw' },
                { url: 'https://github.com/else/lib.git', branch: 'main', access: 'r' },
              ],
              steps: [],
              extraBuildCommands: 'eval one\neval two',
            },
            {
              warnings: all,
              requestedBy: { id: 'asker-id', name: 'Asha\u200bExample', email: null },
            },
          ),
        ),
      );
      const box = boxOf(page);
      for (const text of [
        '10 warnings, before you approve',
        'The person who asked is not in this workspace.',
        'The person who asked is not in its organization.',
        'The person who asked has 2 other requests waiting.',
        'Unknown workspace: ws_1',
        `New for your organization: ${ORG}`,
        'New image for your organization: golden',
        'The repositories are in 2 git orgs: github.com/acme, github.com/else',
        'Read and write, so its sandboxes can push to it: https://github.com/acme/web.git',
        '2 lines of its commands to check',
        'holds a character nobody would see',
      ]) {
        expect(box).toContain(text);
      }
      // it informs only: the marks below are all still there
      const below = page.slice(page.indexOf(BOX_END));
      for (const text of [
        'not in this workspace, not in its organization',
        'Unknown workspace',
        `New for your organization: ${ORG}`,
        'The repositories are in 2 git orgs',
        'Read and write: its sandboxes can push to it',
        'Check these 2 lines',
        'Asha[U+200B]Example',
      ]) {
        expect(below).toContain(text);
      }
      // the lines themselves are only drawn below
      expect(box).not.toContain('eval one');
    });

    it('says when nothing can be compared or counted, and when the role is not known', () => {
      const unsure = {
        ...quiet,
        isNew: null,
        requester: { place: null, otherPending: null, approvedBefore: null },
      };
      const box = boxOf(textOf(drawn(environment({ repos: readOnly }, { warnings: unsure }))));
      for (const text of [
        'The role of the person who asked is not known.',
        'Could not count the other requests of the person who asked.',
        'Could not compare this request with the approved environments',
      ]) {
        expect(box).toContain(text);
      }
      const missing = boxOf(textOf(drawn(environment({ repos: readOnly }, { warnings: null }))));
      expect(missing).toContain('One warning, before you approve');
      expect(missing).toContain('Some hints are missing');
    });

    it('a hidden character in a field is listed in the box and stops the approval in red below; one in a name only is listed', () => {
      const HIDDEN = 'holds a character nobody would see';
      const RED = 'This request cannot be approved as it stands';
      const inField = textOf(
        drawn(environment({ description: 'a\u200bb', repos: readOnly }, { warnings: quiet })),
      );
      expect(boxOf(inField)).toContain(HIDDEN);
      expect(inField.slice(inField.indexOf('Asked by'))).toContain(RED);
      expect(inField).toContain('description: holds a hidden character');
      const inName = textOf(
        drawn(
          environment(
            { repos: readOnly },
            {
              warnings: quiet,
              requestedBy: { id: 'asker-id', name: 'Asha\u200bExample', email: null },
            },
          ),
        ),
      );
      expect(boxOf(inName)).toContain(HIDDEN);
      expect(inName.slice(inName.indexOf('Asked by'))).not.toContain(RED);
    });

    it('a person who asked and is not in the workspace is listed in the box, and in red below as claw-auth says it stops the approval', () => {
      const LEFT =
        'The person who asked for this is not a member of its workspace now. You can still reject it.';
      const RED = 'This request cannot be approved as it stands';
      const outside = {
        ...quiet,
        requester: { ...quiet.requester, place: { member: false, role: 'ADMIN' } },
      };
      for (const detail of [
        environment(
          { repos: readOnly },
          { warnings: outside, preview: { ok: false, problems: [LEFT] } },
        ),
        edited({ ...before, name: 'Team' }, { problems: [LEFT] }, { warnings: outside }),
      ]) {
        const page = textOf(drawn(detail));
        expect(boxOf(page)).toContain('The person who asked is not in this workspace.');
        const below = page.slice(page.indexOf('Asked by'));
        expect(below).toContain(RED);
        expect(below).toContain(LEFT);
      }
    });

    it('says in one plain line that there is nothing to warn about, with no yellow box', () => {
      const page = drawn(environment({ repos: readOnly }, { warnings: quiet }));
      expect(textOf(page)).toContain('No warnings for this request.');
      expect(page).not.toContain(BOX_END);
      expect(page).not.toContain('border-warning');
    });

    it('lists a change\'s warnings too: what it adds, its steps, and a "Now" that is not the stored profile', () => {
      const added = (org: string, access: string): Record<string, unknown> => ({
        name: org,
        url: `https://github.com/${org}/${org}.git`,
        defaultBranch: 'main',
        workDir: `/workspace/${org}`,
        access,
      });
      const change = edited(
        {
          ...before,
          auxRepos: [added('acme', 'rw'), added('else', 'r')],
          steps: [{ type: 'run', label: 'a', cmd: 'eval x' }],
        },
        { before: { ...before, auxRepos: [] } },
        { warnings: { ...all, isNew: null } },
      );
      const box = boxOf(textOf(drawn(change, false)));
      for (const text of [
        'Unknown workspace: ws_1',
        'Could not compare this request with the approved environments',
        'The repositories are in 2 git orgs: github.com/acme, github.com/else',
        'Read and write, so its sandboxes can push to it: https://github.com/acme/acme.git',
        'One line of its commands to check',
        'The values under "Now" are not exactly the stored profile',
      ]) {
        expect(box).toContain(text);
      }
      // the stored profile is still being checked: nothing is listed yet
      expect(textOf(drawn(change, null))).not.toContain(BOX_END);
      // a change that adds no repository has nothing new to compare
      const plain = textOf(
        drawn(edited({ ...before, name: 'x' }, {}, { warnings: { ...quiet, isNew: null } })),
      );
      expect(plain).toContain('No warnings for this request.');
    });

    it("leaves out the person's place for a git org's new token, which belongs to no workspace", () => {
      const token = {
        kind: 'org-token',
        name: ORG,
        orgTokens: { [ORG]: HASH },
        fields: { replaceOrgToken: ORG, boxHash: HASH },
        warnings: { ...quiet, requester: { ...quiet.requester, place: null }, workspace: null },
      };
      expect(textOf(drawn(token))).toContain('No warnings for this request.');
    });
  });

  it("draws an org's new token with its box, and says so when it is more than that", () => {
    const token = {
      kind: 'org-token',
      name: ORG,
      orgTokens: { [ORG]: HASH },
      fields: { replaceOrgToken: ORG, boxHash: HASH },
      warnings,
    };
    const page = textOf(drawn(token));
    expect(page).toContain(`New git token for GitHub org ${ORG}`);
    expect(page).toContain(HASH);
    expect(
      textOf(drawn({ ...token, orgTokens: { ...token.orgTokens, 'github.com/b': HASH } })),
    ).toContain('cannot be shown');
  });
});
