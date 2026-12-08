import type { Session } from '@xyne/kata-sdk';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSdlcCommitIdentityScript,
  buildSdlcGitCleanupScript,
  cleanupSdlcGitCredentialMaterial,
  requestSdlcRepositoryAccess,
  setSdlcCommitIdentity,
} from './sdlc-repository-access.js';

const binding = { repoId: 'repo-1', workspaceId: 'ws-1', actorUserId: 'user-1' };
const transport = {
  authUrl: 'https://claw-auth.example/',
  serviceAuth: (method: string, url: string) => ({ 'x-service-assertion': `sig:${method}:${url}` }),
  runSessionId: 'wf-run-1',
  sessionToken: 'session-token',
};
const repository = {
  name: 'torana',
  cloneUrl: 'https://bb.example.net/scm/lp/torana.git',
  baseBranch: 'master',
};
const identity = { name: 'Account alice', email: 'alice@example.com' };
// made up
const LOGIN = 'TEST-ONLY-login-0123456789';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestSdlcRepositoryAccess', () => {
  it('asks for the Actor and repository only, and sends no key', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, repository, identity }) });
    vi.stubGlobal('fetch', fetchMock);

    const result = await requestSdlcRepositoryAccess(binding, transport);

    expect(result).toEqual({ repository, identity });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://claw-auth.example/claw/api/v1/sessions/wf-run-1/sdlc/repository-access');
    expect((init as RequestInit).headers).toMatchObject({
      'x-service-assertion': 'sig:POST:https://claw-auth.example/claw/api/v1/sessions/wf-run-1/sdlc/repository-access',
      Authorization: 'Bearer session-token',
    });
    expect(JSON.parse(String((init as RequestInit).body))).toEqual(binding);
  });

  it('keeps only the repository and the commit identity from the answer, whatever else it holds', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        repository: { ...repository, token: LOGIN },
        identity: { ...identity, password: LOGIN },
        envelope: { version: 1, ciphertext: LOGIN },
        username: 'someone',
        password: LOGIN,
      }),
    }));

    const result = await requestSdlcRepositoryAccess(binding, transport);

    expect(result).toEqual({ repository, identity });
    expect(JSON.stringify(result)).not.toContain(LOGIN);
  });

  it('returns no identity when Spaces has none for the repository', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, repository, identity: null }) }));
    expect(await requestSdlcRepositoryAccess(binding, transport)).toEqual({ repository, identity: null });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, repository, identity: { name: 'x' } }) }));
    expect(await requestSdlcRepositoryAccess(binding, transport)).toEqual({ repository, identity: null });
  });

  it('surfaces the backend refusal reason', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: 'You are not a member of this repository' }),
    }));
    await expect(requestSdlcRepositoryAccess(binding, transport))
      .rejects.toThrow('HTTP 403): You are not a member of this repository');
  });

  it('refuses an answer with no usable repository coordinates', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, repository: { name: 'torana' } }) }));
    await expect(requestSdlcRepositoryAccess(binding, transport)).rejects.toThrow('no repository coordinates');
  });

  it('fails before calling claw-auth when the run session token is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestSdlcRepositoryAccess(binding, { ...transport, sessionToken: '' }))
      .rejects.toThrow('Claw auth URL, service signer or session token is unavailable');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('what is sent into the sandbox', () => {
  function recordingSession(exitCode = 0) {
    const files: { path: string; content: string }[] = [];
    const commands: string[] = [];
    const session = {
      id: 'sandbox-1',
      commands: { run: vi.fn(async (command: string) => { commands.push(command); return { exitCode, stdout: '', stderr: '' }; }) },
      files: { write: vi.fn(async (path: string, content: Buffer) => { files.push({ path, content: content.toString('utf8') }); }) },
    } as unknown as Session;
    return { session, files, commands };
  }

  it('setting the commit identity sends one script and one command, with a name, an email and the clone address', async () => {
    const { session, files, commands } = recordingSession();
    await setSdlcCommitIdentity(session, { repository, identity });
    expect(files.map((f) => f.path)).toEqual(['/tmp/.sdlc-install.cjs']);
    expect(commands).toEqual(['node /tmp/.sdlc-install.cjs']);
    expect(files[0]!.content).toContain('"name":"Account alice"');
    expect(files[0]!.content).toContain('"email":"alice@example.com"');
    expect(files[0]!.content).toContain(repository.cloneUrl);
    // nothing that makes, opens or stores a login
    for (const forbidden of ['generateKeyPairSync', 'createDecipheriv', 'diffieHellman', 'username=', 'password=', 'useHttpPath', 'envelope"']) {
      expect(files[0]!.content).not.toContain(forbidden);
    }
  });

  it('says so when the script fails in the sandbox', async () => {
    const { session } = recordingSession(1);
    await expect(setSdlcCommitIdentity(session, { repository, identity })).rejects.toThrow('Sandbox commit identity setup failed');
  });

  it('cleanup sends its script and sweeps every file of this flow', async () => {
    const { session, files, commands } = recordingSession();
    await cleanupSdlcGitCredentialMaterial(session);
    expect(files.map((f) => f.path)).toEqual(['/tmp/.sdlc-cleanup.cjs']);
    expect(commands).toEqual(['node /tmp/.sdlc-cleanup.cjs; rm -rf /tmp/.sdlc-*']);
  });
});

describe('the scripts, run for real against git', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  function sandbox() {
    const root = mkdtempSync(join(tmpdir(), 'sdlc-access-'));
    roots.push(root);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: root, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' };
    writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const git = (...args: string[]) => execFileSync('git', args, { env, encoding: 'utf8' }).trim();
    const node = (script: string) => {
      const path = join(root, '.sdlc-run.cjs');
      writeFileSync(path, script);
      return spawnSync('node', [path], { env, encoding: 'utf8' });
    };
    const setIdentity = (cloneUrl: string, who: { name: string; email: string } | null) =>
      node(buildSdlcCommitIdentityScript({ cloneUrl, identity: who, root }));
    /** What git would send as a login for this path: empty when it has none. */
    const loginFor = (path: string) =>
      spawnSync('git', ['credential', 'fill'], { env, encoding: 'utf8', input: `protocol=https\nhost=bb.example.net\npath=${path}\n\n` }).stdout;
    const identityOf = (cloneUrl: string) => {
      const repo = mkdtempSync(join(root, 'repo-'));
      git('init', '-q', repo);
      git('-C', repo, 'remote', 'add', 'origin', cloneUrl);
      return `${git('-C', repo, 'config', 'user.name')} <${git('-C', repo, 'config', 'user.email')}>`;
    };
    /** Leaves in the sandbox what the version before this one wrote: a helper file holding the login, wired into git, and its leftovers. */
    const leftByOlderVersion = (cloneUrl: string) => {
      const helper = join(root, '.sdlc-git-credential-0123456789abcdef');
      writeFileSync(helper, `#!/bin/sh\ncase "$1" in\nget) printf "%s\\n" 'username=old.login' 'password=${LOGIN}' ;;\nesac\n`, { mode: 0o700 });
      git('config', '--global', '--add', `credential.${cloneUrl}.helper`, '');
      git('config', '--global', '--add', `credential.${cloneUrl}.helper`, helper);
      git('config', '--global', 'credential.https://bb.example.net.useHttpPath', 'true');
      writeFileSync(join(root, '.sdlc-private-key'), 'TEST-ONLY-not-a-key');
      writeFileSync(join(root, '.sdlc-envelope.json'), '{}');
      return helper;
    };
    return { root, git, node, setIdentity, loginFor, identityOf, leftByOlderVersion };
  }

  it('gives each repository its own commit identity and no login, then cleanup removes the identities', () => {
    const box = sandbox();
    const torana = 'https://bb.example.net/scm/lp/torana.git';
    const pluto = 'https://bb.example.net/scm/lp/pluto.git';
    expect(box.setIdentity(torana, { name: 'Account alice', email: 'alice@example.com' }).status).toBe(0);
    expect(box.setIdentity(pluto, { name: 'Account bob', email: 'bob@example.com' }).status).toBe(0);

    expect(box.identityOf(torana)).toBe('Account alice <alice@example.com>');
    expect(box.identityOf(pluto)).toBe('Account bob <bob@example.com>');
    // git has nothing to log in with, for either repository
    expect(box.loginFor('scm/lp/torana.git')).not.toContain('password=');
    expect(box.loginFor('scm/lp/pluto.git')).not.toContain('password=');
    expect(box.git('config', '--global', '--list')).not.toContain('credential');
    expect(readdirSync(box.root).filter((name) => name.startsWith('.sdlc-git-credential-'))).toEqual([]);

    expect(box.node(buildSdlcGitCleanupScript(box.root)).status).toBe(0);
    expect(box.git('config', '--global', '--list')).toBe('');
    expect(readdirSync(box.root).filter((name) => name.startsWith('.sdlc-'))).toEqual([]);
  });

  it('removes a login an older version left in the sandbox, before git is used again', () => {
    const box = sandbox();
    const torana = 'https://bb.example.net/scm/lp/torana.git';
    const helper = box.leftByOlderVersion(torana);
    // the older version's login really is live in this sandbox
    expect(box.loginFor('scm/lp/torana.git')).toContain(`password=${LOGIN}`);

    expect(box.setIdentity(torana, { name: 'Account alice', email: 'alice@example.com' }).status).toBe(0);

    expect(box.loginFor('scm/lp/torana.git')).not.toContain('password=');
    expect(existsSync(helper)).toBe(false);
    expect(existsSync(join(box.root, '.sdlc-private-key'))).toBe(false);
    expect(existsSync(join(box.root, '.sdlc-envelope.json'))).toBe(false);
    // no helper is wired into git any more (the leftover line only says "send the path", and holds nothing)
    const config = box.git('config', '--global', '--list');
    expect(config).not.toContain('.helper=');
    expect(config).not.toContain('.sdlc-git-credential-');
    expect(box.identityOf(torana)).toBe('Account alice <alice@example.com>');
    for (const name of readdirSync(box.root)) {
      if (name.startsWith('.sdlc-')) expect(readFileSync(join(box.root, name), 'utf8')).not.toContain(LOGIN);
    }
  });

  it('with no identity to set it still removes an older login, and sets nothing', () => {
    const box = sandbox();
    const torana = 'https://bb.example.net/scm/lp/torana.git';
    box.leftByOlderVersion(torana);
    expect(box.setIdentity(torana, null).status).toBe(0);
    expect(box.loginFor('scm/lp/torana.git')).not.toContain('password=');
    expect(box.git('config', '--global', '--list')).toBe('credential.https://bb.example.net.usehttppath=true');
  });

  it('keeps an identity set earlier in the run when a second repository is set up', () => {
    const box = sandbox();
    const torana = 'https://bb.example.net/scm/lp/torana.git';
    const pluto = 'https://bb.example.net/scm/lp/pluto.git';
    expect(box.setIdentity(torana, { name: 'Account alice', email: 'alice@example.com' }).status).toBe(0);
    expect(box.setIdentity(pluto, null).status).toBe(0);
    expect(box.identityOf(torana)).toBe('Account alice <alice@example.com>');
  });

  it('refuses a clone address or an identity it cannot write safely, and sets nothing', () => {
    const box = sandbox();
    for (const [cloneUrl, who] of [
      ['http://bb.example.net/scm/lp/torana.git', { name: 'Account alice', email: 'alice@example.com' }],
      ['https://bb.example.net/scm/lp/tor ana.git', { name: 'Account alice', email: 'alice@example.com' }],
      ['https://bb.example.net/scm/lp/torana.git', { name: 'Account alice', email: 'not-an-email' }],
      ['https://bb.example.net/scm/lp/torana.git', { name: '<>', email: 'alice@example.com' }],
    ] as const) {
      const result = box.setIdentity(cloneUrl, who);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('SDLC commit identity setup failed');
      expect(box.git('config', '--global', '--list')).toBe('');
    }
  });

  it('removes itself after running', () => {
    const box = sandbox();
    expect(box.setIdentity('https://bb.example.net/scm/lp/torana.git', { name: 'Account alice', email: 'alice@example.com' }).status).toBe(0);
    expect(existsSync(join(box.root, '.sdlc-run.cjs'))).toBe(false);
  });
});
