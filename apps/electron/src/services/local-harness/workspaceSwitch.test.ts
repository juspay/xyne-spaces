import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron-log/main', () => ({ default: { info: vi.fn(), warn: vi.fn() } }));

import { isValidBranchName, switchGitBranch } from './workspace';

let repo = '';
const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'xyne-switch-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('branch', 'feature/x');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('switchGitBranch', () => {
  it('switches to an existing branch', async () => {
    expect(await switchGitBranch(repo, 'feature/x')).toEqual({ ok: true, current: 'feature/x' });
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/x');
  });

  it('creates a new branch from a base', async () => {
    expect(await switchGitBranch(repo, 'fix/y', { create: true, base: 'main' })).toEqual({
      ok: true,
      current: 'fix/y',
    });
  });

  it('refuses when tracked files have uncommitted changes', async () => {
    writeFileSync(join(repo, 'a.txt'), 'two\n');
    const result = await switchGitBranch(repo, 'feature/x');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toBe('dirty');
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it('ignores untracked files', async () => {
    writeFileSync(join(repo, 'new.txt'), 'scratch\n');
    expect((await switchGitBranch(repo, 'feature/x')).ok).toBe(true);
  });

  it('reports a missing branch as a failure', async () => {
    const result = await switchGitBranch(repo, 'nope');
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toBe('failed');
  });

  it('rejects names git would treat as options or ranges', () => {
    expect(isValidBranchName('feature/x')).toBe(true);
    expect(isValidBranchName('-rf')).toBe(false);
    expect(isValidBranchName('a..b')).toBe(false);
    expect(isValidBranchName('a b')).toBe(false);
    expect(isValidBranchName('x.lock')).toBe(false);
  });
});

describe('ensureWorktree', () => {
  it('creates a worktree for the chat on a new branch and reuses it after', async () => {
    const { ensureWorktree } = await import('./workspace');
    const first = await ensureWorktree(repo, 'chat-abc123def456');
    expect(first.ok && first.created).toBe(true);
    if (!first.ok) return;
    expect(first.path).toBe(join(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8' }).trim(), '.xyne', 'worktrees', 'chat-abc123def456'));
    expect(first.branch).toBe('xyne/abc123def456');
    expect(git('status', '--porcelain')).toBe('');
    const again = await ensureWorktree(repo, 'chat-abc123def456');
    expect(again).toEqual({ ok: true, path: first.path, branch: 'xyne/abc123def456', created: false });
  });

  it('uses the named branch and base', async () => {
    const { ensureWorktree } = await import('./workspace');
    const result = await ensureWorktree(repo, 'chat-2', { branch: 'fix/named', baseBranch: 'feature/x' });
    expect(result.ok && result.branch).toBe('fix/named');
    expect(git('rev-parse', 'fix/named')).toBe(git('rev-parse', 'feature/x'));
  });

  it('starts from a remote that is not named origin', async () => {
    const { ensureWorktree } = await import('./workspace');
    const upstream = mkdtempSync(join(tmpdir(), 'xyne-upstream-'));
    try {
      execFileSync('git', ['clone', '-q', '--bare', repo, upstream]);
      git('remote', 'add', 'upstream', upstream);
      execFileSync('git', ['--git-dir', upstream, 'update-ref', 'refs/heads/main', git('rev-parse', 'main')]);
      writeFileSync(join(repo, 'a.txt'), 'local only\n');
      git('commit', '-q', '-am', 'local only');
      const made = await ensureWorktree(repo, 'chat-upstream', { baseBranch: 'main', startFromRemote: true });
      if (!made.ok) throw new Error(made.message);
      expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: made.path, encoding: 'utf8' }).trim()).toBe(
        git('rev-parse', 'upstream/main'),
      );
      expect(git('rev-parse', 'upstream/main')).not.toBe(git('rev-parse', 'main'));
    } finally {
      rmSync(upstream, { recursive: true, force: true });
    }
  });

  it('explains when the folder is not a git repository', async () => {
    const { ensureWorktree } = await import('./workspace');
    const plain = mkdtempSync(join(tmpdir(), 'xyne-plain-'));
    try {
      const result = await ensureWorktree(plain, 'chat-3');
      expect(result.ok).toBe(false);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe('worktree actions', () => {
  it('reports, commits, discards and removes a chat worktree', async () => {
    const { ensureWorktree, findXyneWorktree, runWorktreeAction } = await import('./workspace');
    const made = await ensureWorktree(repo, 'chat-actions', { branch: 'xyne/actions' });
    if (!made.ok) throw new Error(made.message);
    expect(await findXyneWorktree(repo, 'xyne/actions')).toBe(made.path);
    expect(await findXyneWorktree(repo, 'main')).toBeNull();

    writeFileSync(join(made.path, 'b.txt'), 'new\n');
    expect(await runWorktreeAction(made.path, 'status')).toEqual({ ok: true, changedFiles: 1, commits: 0 });
    expect((await runWorktreeAction(made.path, 'remove')).ok).toBe(false);

    expect(await runWorktreeAction(made.path, 'commit', 'Add b')).toEqual({ ok: true, changedFiles: 0, commits: 1 });

    writeFileSync(join(made.path, 'c.txt'), 'scratch\n');
    writeFileSync(join(made.path, 'a.txt'), 'changed\n');
    expect(await runWorktreeAction(made.path, 'discard')).toEqual({ ok: true, changedFiles: 0, commits: 1 });

    expect(await runWorktreeAction(made.path, 'remove')).toEqual({ ok: true, changedFiles: 0, commits: 1, removed: true });
    expect(await findXyneWorktree(repo, 'xyne/actions')).toBeNull();
    expect(git('branch', '--list', 'xyne/actions')).toContain('xyne/actions');
  });

  it('runs the repo worktree setup script only when allowed', async () => {
    const { ensureWorktree } = await import('./workspace');
    const { mkdirSync, existsSync } = await import('fs');
    mkdirSync(join(repo, '.xyne'), { recursive: true });
    writeFileSync(join(repo, '.xyne', 'worktree-setup.sh'), 'echo ready > setup-ran.txt\n');

    const skipped = await ensureWorktree(repo, 'chat-ask');
    if (!skipped.ok) throw new Error(skipped.message);
    expect(existsSync(join(skipped.path, 'setup-ran.txt'))).toBe(false);
    expect(skipped.setupSkipped).toMatch(/\.xyne\/worktree-setup\.sh$/);

    const made = await ensureWorktree(repo, 'chat-setup', { runSetup: true });
    if (!made.ok) throw new Error(made.message);
    expect(existsSync(join(made.path, 'setup-ran.txt'))).toBe(true);
    expect(made.setupSkipped).toBeUndefined();
  });

  it('prefers the setup script committed on the branch', async () => {
    const { ensureWorktree } = await import('./workspace');
    const { mkdirSync, existsSync } = await import('fs');
    mkdirSync(join(repo, '.xyne'), { recursive: true });
    writeFileSync(join(repo, '.xyne', 'worktree-setup.sh'), 'echo branch > from-branch.txt\n');
    git('add', '-f', '.xyne/worktree-setup.sh');
    git('commit', '-q', '-m', 'setup');
    writeFileSync(join(repo, '.xyne', 'worktree-setup.sh'), 'echo local > from-local.txt\n');
    const made = await ensureWorktree(repo, 'chat-branch-setup', { runSetup: true });
    if (!made.ok) throw new Error(made.message);
    expect(existsSync(join(made.path, 'from-branch.txt'))).toBe(true);
    expect(existsSync(join(made.path, 'from-local.txt'))).toBe(false);
  });
});

describe('push and pull request', () => {
  it('links the pull request once the branch is on the remote', async () => {
    const { ensureWorktree, runWorktreeAction } = await import('./workspace');
    git('remote', 'add', 'origin', 'git@github.com:acme/app.git');
    const made = await ensureWorktree(repo, 'chat-pr', { branch: 'xyne/pr' });
    if (!made.ok) throw new Error(made.message);
    writeFileSync(join(made.path, 'b.txt'), 'new\n');
    await runWorktreeAction(made.path, 'commit', 'Add b');
    expect(await runWorktreeAction(made.path, 'status')).toEqual({ ok: true, changedFiles: 0, commits: 1 });

    git('update-ref', 'refs/remotes/origin/xyne/pr', 'xyne/pr');
    expect(await runWorktreeAction(made.path, 'status')).toEqual({
      ok: true,
      changedFiles: 0,
      commits: 0,
      pullRequestUrl: 'https://github.com/acme/app/compare/xyne/pr?expand=1',
    });
  });

  it('shows a rejected push in plain words', async () => {
    const { pushErrorMessage } = await import('./workspace');
    expect(pushErrorMessage('\u001b[0;31mBlocked by policy\u001b[0m\nerror: failed to push some refs to x\n')).toBe(
      "Couldn't push: Blocked by policy",
    );
    expect(pushErrorMessage('To github.com:a/b.git\n ! [rejected] main (fetch first)\nhint: pull first\n')).toBe(
      "Couldn't push: ! [rejected] main (fetch first)",
    );
    expect(pushErrorMessage('')).toBe("Couldn't push.");
  });

  it('says why a push without a remote fails', async () => {
    const { ensureWorktree, runWorktreeAction } = await import('./workspace');
    const made = await ensureWorktree(repo, 'chat-no-remote', { branch: 'xyne/no-remote' });
    if (!made.ok) throw new Error(made.message);
    expect(await runWorktreeAction(made.path, 'push')).toEqual({
      ok: false,
      message: 'This repository has no remote to push to.',
    });
  });

  it('builds the pull request page from any remote spelling', async () => {
    const { pullRequestUrl } = await import('./workspace');
    expect(pullRequestUrl('git@github.com:juspay/xyne-spaces.git\n', 'feature/x')).toBe(
      'https://github.com/juspay/xyne-spaces/compare/feature/x?expand=1',
    );
    expect(pullRequestUrl('git@github-work:juspay/xyne-spaces.git', 'main')).toBe(
      'https://github.com/juspay/xyne-spaces/compare/main?expand=1',
    );
    expect(pullRequestUrl('https://user:token@github.com/juspay/xyne-spaces', 'a')).toBe(
      'https://github.com/juspay/xyne-spaces/compare/a?expand=1',
    );
    expect(pullRequestUrl('ssh://git@gitlab.com:22/group/sub/app.git', 'fix/1')).toBe(
      'https://gitlab.com/group/sub/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix%2F1',
    );
    expect(pullRequestUrl('/tmp/bare-repo', 'main')).toBeNull();
    expect(pullRequestUrl('https://example.com/acme/app.git', 'main')).toBeNull();
    expect(pullRequestUrl('git@github.com:acme/app.git', '-bad')).toBeNull();
  });
});

describe('searchProjectFiles', () => {
  it('ranks name matches first, lists folders, keeps untracked files and skips ignored ones', async () => {
    const { searchProjectFiles } = await import('./workspace');
    const { mkdirSync } = await import('fs');
    mkdirSync(join(repo, 'src', 'components'), { recursive: true });
    writeFileSync(join(repo, 'src', 'components', 'Button.tsx'), 'x\n');
    writeFileSync(join(repo, 'src', 'buttonHelpers.ts'), 'x\n');
    writeFileSync(join(repo, '.gitignore'), 'secret.env\n');
    writeFileSync(join(repo, 'secret.env'), 'x\n');
    git('add', 'src/components/Button.tsx', '.gitignore');
    git('commit', '-q', '-m', 'files');

    const byButton = await searchProjectFiles(repo, 'button');
    expect(byButton.slice(0, 2).map((e) => e.path)).toEqual(['src/components/Button.tsx', 'src/buttonHelpers.ts']);
    expect((await searchProjectFiles(repo, 'comp'))[0]).toEqual({ path: 'src/components', kind: 'dir' });
    expect((await searchProjectFiles(repo, 'secret')).length).toBe(0);
    const top = await searchProjectFiles(repo, '');
    expect(top).toContainEqual({ path: 'src', kind: 'dir' });
    expect(top).toContainEqual({ path: 'a.txt', kind: 'file' });
  });
});

