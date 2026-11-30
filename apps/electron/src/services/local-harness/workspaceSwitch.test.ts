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
