import { execFile } from 'child_process';
import { promises as fsp } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join, relative, resolve, sep } from 'path';
import log from 'electron-log/main';
import type { LocalHarnessWorkspaceDiff, LocalHarnessWorkspaceSpec } from './contract';

export const WORKSPACE_MAX_PATCH_BYTES = 2 * 1024 * 1024;
export const WORKSPACE_MAX_STAT_BYTES = 20 * 1024;
export const WORKSPACE_LIST_LIMIT = 50;

const GIT_META_TIMEOUT_MS = 3000;
const GIT_DIFF_TIMEOUT_MS = 10000;
const GIT_MAX_BUFFER = 8 * 1024 * 1024;
const TRUNCATION_NOTE = '\n[truncated]\n';

export interface LocalWorkspaceEntry {
  path: string;
  name: string;
  addedAt: string;
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: GIT_MAX_BUFFER,
        shell: false,
        windowsHide: true,
        ...(env ? { env: { ...process.env, ...env } } : {}),
      },
      (err, stdout, stderr) => {
        const text = typeof stdout === 'string' ? stdout : String(stdout ?? '');
        const errText = typeof stderr === 'string' ? stderr : String(stderr ?? '');
        resolvePromise({ ok: !err, stdout: text, stderr: errText });
      },
    );
  });
}

const GIT_SWITCH_TIMEOUT_MS = 30000;
const GIT_FETCH_TIMEOUT_MS = 30000;
const NO_PROMPT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };

export async function fetchGitRemotes(cwd: string): Promise<boolean> {
  const remotes = await runGit(cwd, ['remote'], GIT_META_TIMEOUT_MS);
  if (!remotes.ok || !remotes.stdout.trim()) return false;
  return (await runGit(cwd, ['fetch', '--prune', '--quiet'], GIT_FETCH_TIMEOUT_MS, NO_PROMPT_ENV)).ok;
}
const GIT_BRANCH_NAME = /^(?![-/.])[A-Za-z0-9._/-]{1,200}$/;

export function isValidBranchName(name: string): boolean {
  return GIT_BRANCH_NAME.test(name) && !name.includes('..') && !name.endsWith('/') && !name.endsWith('.lock');
}

export type SwitchBranchResult =
  | { ok: true; current: string }
  | { ok: false; reason: 'dirty' | 'invalid' | 'failed' | 'busy'; message: string };

async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await runGit(cwd, ['rev-parse', '--verify', '--quiet', ref], GIT_META_TIMEOUT_MS)).ok;
}

const GIT_WORKTREE_TIMEOUT_MS = 120000;

async function remoteForBranch(repoRoot: string, branch: string): Promise<string | null> {
  const configured = await runGit(repoRoot, ['config', '--get', `branch.${branch}.remote`], GIT_META_TIMEOUT_MS);
  const name = configured.ok ? configured.stdout.trim() : '';
  if (name && name !== '.') return name;
  const remotes = await runGit(repoRoot, ['remote'], GIT_META_TIMEOUT_MS);
  const list = remotes.ok ? remotes.stdout.split('\n').map((r) => r.trim()).filter(Boolean) : [];
  return list.includes('origin') ? 'origin' : (list[0] ?? null);
}
export const WORKTREE_ROOT = join('.xyne', 'worktrees');

export type WorktreeResult =
  | { ok: true; path: string; branch: string; created: boolean; setupSkipped?: string }
  | { ok: false; message: string };

async function excludeWorktreeRoot(repoRoot: string): Promise<void> {
  const excludePath = await runGit(repoRoot, ['rev-parse', '--git-path', 'info/exclude'], GIT_META_TIMEOUT_MS);
  if (!excludePath.ok) return;
  const file = resolve(repoRoot, excludePath.stdout.trim());
  const current = await fsp.readFile(file, 'utf8').catch(() => '');
  if (current.split('\n').some((line) => line.trim() === '.xyne/')) return;
  await fsp.mkdir(resolve(file, '..'), { recursive: true }).catch(() => undefined);
  await fsp.appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}.xyne/\n`).catch(() => undefined);
}

export async function ensureWorktree(
  folder: string,
  id: string,
  options: { baseBranch?: string; branch?: string; startFromRemote?: boolean; runSetup?: boolean } = {},
): Promise<WorktreeResult> {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) return { ok: false, message: 'This chat has no usable id for a worktree.' };
  const top = await runGit(folder, ['rev-parse', '--show-toplevel'], GIT_META_TIMEOUT_MS);
  if (!top.ok || !top.stdout.trim()) {
    return { ok: false, message: "This folder isn't a git repository, so it can't have a worktree." };
  }
  const repoRoot = top.stdout.trim();
  const path = join(repoRoot, WORKTREE_ROOT, id);
  if (await isExistingDirectory(path)) {
    const head = await runGit(path, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_META_TIMEOUT_MS);
    if (head.ok) return { ok: true, path, branch: head.stdout.trim(), created: false };
  }
  const branch = options.branch?.trim() || `xyne/${id.slice(-12)}`;
  if (!isValidBranchName(branch) || (options.baseBranch && !isValidBranchName(options.baseBranch))) {
    return { ok: false, message: 'That branch name is not valid.' };
  }
  let base = options.baseBranch?.trim() || '';
  if (!base) {
    const head = await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_META_TIMEOUT_MS);
    base = head.ok ? head.stdout.trim() : 'HEAD';
  }
  if (options.startFromRemote && !(await refExists(repoRoot, `refs/remotes/${base}`))) {
    const remote = await remoteForBranch(repoRoot, base);
    if (remote) {
      await runGit(repoRoot, ['fetch', remote, base], GIT_WORKTREE_TIMEOUT_MS, NO_PROMPT_ENV);
      if (await refExists(repoRoot, `refs/remotes/${remote}/${base}`)) base = `${remote}/${base}`;
    }
  }
  await excludeWorktreeRoot(repoRoot);
  const exists = await refExists(repoRoot, `refs/heads/${branch}`);
  const args = exists ? ['worktree', 'add', path, branch] : ['worktree', 'add', '-b', branch, path, base];
  const added = await runGit(repoRoot, args, GIT_WORKTREE_TIMEOUT_MS);
  if (!added.ok) {
    const detail = added.stderr.trim().split('\n')[0]?.replace(/^(fatal|error):\s*/, '') ?? '';
    return { ok: false, message: detail ? `Couldn't create the worktree: ${detail}` : "Couldn't create the worktree." };
  }
  log.info(`[LocalHarness] created worktree ${path} on ${branch} from ${base}`);
  const script = await findWorktreeSetupScript(repoRoot, path);
  if (script && !options.runSetup) return { ok: true, path, branch, created: true, setupSkipped: script };
  if (script) await runWorktreeSetup(script, repoRoot, path);
  return { ok: true, path, branch, created: true };
}

const WORKTREE_SETUP_TIMEOUT_MS = 10 * 60 * 1000;
export const WORKTREE_SETUP_SCRIPT = join('.xyne', 'worktree-setup.sh');

async function findWorktreeSetupScript(repoRoot: string, worktreePath: string): Promise<string | null> {
  for (const candidate of [join(worktreePath, WORKTREE_SETUP_SCRIPT), join(repoRoot, WORKTREE_SETUP_SCRIPT)]) {
    if (await fsp.access(candidate).then(() => true, () => false)) return candidate;
  }
  return null;
}

function runWorktreeSetup(script: string, repoRoot: string, worktreePath: string): Promise<void> {
  return new Promise<void>((done) => {
    execFile(
      'sh',
      [script],
      {
        cwd: worktreePath,
        timeout: WORKTREE_SETUP_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        env: { ...process.env, ...NO_PROMPT_ENV, XYNE_REPO_ROOT: repoRoot, XYNE_WORKTREE: worktreePath },
      },
      (err) => {
        if (err) log.warn(`[LocalHarness] worktree setup failed in ${worktreePath}: ${err.message}`);
        else log.info(`[LocalHarness] worktree setup ran in ${worktreePath}`);
        done();
      },
    );
  });
}

export type WorktreeAction = 'status' | 'commit' | 'discard' | 'remove';

export type WorktreeActionResult =
  | { ok: true; changedFiles: number; commits: number; removed?: boolean }
  | { ok: false; message: string };

export async function findXyneWorktree(folder: string, branch: string): Promise<string | null> {
  if (!isValidBranchName(branch)) return null;
  const top = await runGit(folder, ['rev-parse', '--show-toplevel'], GIT_META_TIMEOUT_MS);
  if (!top.ok) return null;
  const root = join(top.stdout.trim(), WORKTREE_ROOT);
  const list = await runGit(folder, ['worktree', 'list', '--porcelain'], GIT_META_TIMEOUT_MS);
  if (!list.ok) return null;
  for (const block of list.stdout.split(/\n\n+/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const ref = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (path && ref === branch && isPathInside(root, path) && path !== root) return path;
  }
  return null;
}

async function worktreeCounts(path: string): Promise<{ changedFiles: number; commits: number }> {
  const status = await runGit(path, ['status', '--porcelain'], GIT_META_TIMEOUT_MS);
  const changedFiles = status.ok ? status.stdout.split('\n').filter((l) => l.trim()).length : 0;
  const head = await runGit(path, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_META_TIMEOUT_MS);
  const branch = head.ok ? head.stdout.trim() : '';
  const own = branch
    ? await runGit(
        path,
        ['rev-list', '--count', 'HEAD', '--not', `--exclude=${branch}`, '--branches', '--remotes'],
        GIT_META_TIMEOUT_MS,
      )
    : null;
  const commits = own?.ok ? Number.parseInt(own.stdout.trim(), 10) || 0 : 0;
  return { changedFiles, commits };
}

export async function runWorktreeAction(
  path: string,
  action: WorktreeAction,
  message?: string,
): Promise<WorktreeActionResult> {
  if (action === 'commit') {
    const text = (message ?? '').trim().slice(0, 500) || 'Changes from a Xyne chat';
    if (!(await runGit(path, ['add', '-A'], GIT_SWITCH_TIMEOUT_MS)).ok) {
      return { ok: false, message: "Couldn't stage the changes." };
    }
    const committed = await runGit(path, ['commit', '-m', text], GIT_SWITCH_TIMEOUT_MS, NO_PROMPT_ENV);
    if (!committed.ok) {
      const detail = (committed.stdout + committed.stderr).trim().split('\n')[0] ?? '';
      return { ok: false, message: detail ? `Couldn't commit: ${detail}` : "Couldn't commit." };
    }
  } else if (action === 'discard') {
    const reset = await runGit(path, ['reset', '--hard', 'HEAD'], GIT_SWITCH_TIMEOUT_MS);
    const clean = reset.ok ? await runGit(path, ['clean', '-fd'], GIT_SWITCH_TIMEOUT_MS) : reset;
    if (!clean.ok) return { ok: false, message: "Couldn't discard the changes." };
  } else if (action === 'remove') {
    const counts = await worktreeCounts(path);
    if (counts.changedFiles > 0) {
      return { ok: false, message: 'This worktree has uncommitted changes. Commit or discard them first.' };
    }
    const removed = await runGit(path, ['worktree', 'remove', path], GIT_SWITCH_TIMEOUT_MS);
    if (!removed.ok) return { ok: false, message: "Couldn't delete the worktree." };
    return { ok: true, changedFiles: 0, commits: counts.commits, removed: true };
  }
  return { ok: true, ...(await worktreeCounts(path)) };
}

export async function switchGitBranch(
  cwd: string,
  branch: string,
  options: { create?: boolean; base?: string } = {},
): Promise<SwitchBranchResult> {
  if (!isValidBranchName(branch) || (options.base !== undefined && !isValidBranchName(options.base))) {
    return { ok: false, reason: 'invalid', message: 'That branch name is not valid.' };
  }
  const status = await runGit(cwd, ['status', '--porcelain', '--untracked-files=no'], GIT_META_TIMEOUT_MS);
  if (!status.ok) return { ok: false, reason: 'failed', message: "Couldn't read this folder's git status." };
  if (status.stdout.trim()) {
    return {
      ok: false,
      reason: 'dirty',
      message: 'This folder has uncommitted changes. Commit them first, or use New worktree.',
    };
  }
  let args: string[];
  if (options.create) {
    args = ['switch', '-c', branch, ...(options.base ? [options.base] : [])];
  } else if (await refExists(cwd, `refs/heads/${branch}`)) {
    args = ['switch', branch];
  } else if (await refExists(cwd, `refs/remotes/${branch}`)) {
    const local = branch.slice(branch.indexOf('/') + 1);
    args = (await refExists(cwd, `refs/heads/${local}`)) ? ['switch', local] : ['switch', '--track', branch];
  } else {
    args = ['switch', branch];
  }
  const switched = await runGit(cwd, args, GIT_SWITCH_TIMEOUT_MS);
  if (!switched.ok) {
    const detail = switched.stderr.trim().split('\n')[0]?.replace(/^(fatal|error):\s*/, '') ?? '';
    return { ok: false, reason: 'failed', message: detail || "Couldn't switch branches." };
  }
  const head = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_META_TIMEOUT_MS);
  return { ok: true, current: head.stdout.trim() || branch };
}

export function isPathInside(parent: string, candidate: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export async function realPathOrNull(target: string): Promise<string | null> {
  try {
    return await fsp.realpath(target);
  } catch {
    return null;
  }
}

export async function isExistingDirectory(target: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(target);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export function isRejectedWorkspacePath(realPath: string, userDataDir: string): string | null {
  const home = resolve(homedir());
  const root = resolve(sep);
  if (resolve(realPath) === root) return 'filesystem root';
  if (resolve(realPath) === home) return 'home directory';
  if (isPathInside(userDataDir, realPath)) return 'app data directory';
  return null;
}

export async function readGitMetadata(cwd: string): Promise<{ branch?: string; remote?: string }> {
  const meta: { branch?: string; remote?: string } = {};
  const branch = await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_META_TIMEOUT_MS);
  if (branch.ok) {
    const value = branch.stdout.trim();
    if (value) meta.branch = value;
  }
  const remote = await runGit(cwd, ['remote', 'get-url', 'origin'], GIT_META_TIMEOUT_MS);
  if (remote.ok) {
    const value = remote.stdout.trim();
    if (value) meta.remote = value;
  }
  return meta;
}

const GIT_BRANCH_LIST_LIMIT = 200;

export interface LocalGitBranch {
  name: string;
  current: boolean;
  isDefault: boolean;
  /** Checked out in another worktree of this repository. */
  worktree: boolean;
  remote: boolean;
}

export interface LocalGitBranches {
  isRepo: boolean;
  current: string | null;
  branches: LocalGitBranch[];
}

/** Local and remote branches of the repository at `cwd`, most recently committed first. Read-only. */
export async function listGitBranches(cwd: string): Promise<LocalGitBranches> {
  const inside = await runGit(cwd, ['rev-parse', '--is-inside-work-tree'], GIT_META_TIMEOUT_MS);
  if (!inside.ok || inside.stdout.trim() !== 'true') return { isRepo: false, current: null, branches: [] };

  const [refsOut, defaultOut, worktreesOut] = await Promise.all([
    runGit(
      cwd,
      [
        'for-each-ref',
        '--sort=-committerdate',
        `--count=${GIT_BRANCH_LIST_LIMIT}`,
        '--format=%(refname)%09%(refname:short)%09%(HEAD)',
        'refs/heads',
        'refs/remotes',
      ],
      GIT_META_TIMEOUT_MS,
    ),
    runGit(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], GIT_META_TIMEOUT_MS),
    runGit(cwd, ['worktree', 'list', '--porcelain'], GIT_META_TIMEOUT_MS),
  ]);

  // "origin/main" → "main"; repos without a remote HEAD fall back to main/master below.
  const remoteDefault = defaultOut.ok ? defaultOut.stdout.trim().replace(/^[^/]+\//, '') : '';

  // Branches checked out in a worktree other than the main one (the first entry).
  const worktreeBranches = new Set<string>();
  if (worktreesOut.ok) {
    const blocks = worktreesOut.stdout.trim().split(/\n\n+/).slice(1);
    for (const block of blocks) {
      const match = /^branch refs\/heads\/(.+)$/m.exec(block);
      if (match?.[1]) worktreeBranches.add(match[1]);
    }
  }

  const branches: LocalGitBranch[] = [];
  let current: string | null = null;
  if (refsOut.ok) {
    for (const line of refsOut.stdout.split('\n')) {
      const [fullRef, name, head] = line.split('\t');
      if (!fullRef || !name || fullRef.endsWith('/HEAD')) continue;
      const remote = fullRef.startsWith('refs/remotes/');
      const isCurrent = !remote && head === '*';
      if (isCurrent) current = name;
      branches.push({ name, current: isCurrent, isDefault: false, worktree: !remote && worktreeBranches.has(name), remote });
    }
  }

  const localNames = new Set(branches.filter((b) => !b.remote).map((b) => b.name));
  const defaultName =
    remoteDefault && localNames.has(remoteDefault)
      ? remoteDefault
      : ['main', 'master'].find((n) => localNames.has(n)) ?? null;
  for (const branch of branches) branch.isDefault = !branch.remote && branch.name === defaultName;

  // Current first, then the default, then everything else in commit order.
  branches.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.isDefault) - Number(a.isDefault));
  return { isRepo: true, current, branches };
}

export function buildWorkspacePromptSection(workspace: LocalHarnessWorkspaceSpec): string {
  const branchLine = workspace.branch ? ` (git branch \`${workspace.branch}\`)` : '';
  return [
    '## Repository workspace',
    '',
    `Your working directory is \`${workspace.path}\`${branchLine}.`,
    '',
    "- This is the user's own checkout on their machine. Edit the files in place.",
    '- Do not create files outside this directory.',
    '- Run tests and builds with the shell when they help you verify a change.',
    '- Commit only when the user asks, and never push without being asked.',
    '- Finished files are already visible to the user in the folder, so only use `deliver-files` for things they want in the chat.',
  ].join('\n');
}

function clamp(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const room = maxBytes - Buffer.byteLength(TRUNCATION_NOTE, 'utf8');
  const sliced = Buffer.from(text, 'utf8').subarray(0, Math.max(0, room)).toString('utf8');
  return `${sliced}${TRUNCATION_NOTE}`;
}

function untrackedPaths(porcelain: string): string[] {
  const paths: string[] = [];
  for (const line of porcelain.split('\n')) {
    if (!line.startsWith('?? ')) continue;
    let value = line.slice(3).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
      try {
        value = JSON.parse(value) as string;
      } catch {
        continue;
      }
    }
    if (value && !value.endsWith('/')) paths.push(value);
  }
  return paths;
}

export async function collectWorkspaceDiff(cwd: string): Promise<LocalHarnessWorkspaceDiff | null> {
  try {
    const inside = await runGit(cwd, ['rev-parse', '--is-inside-work-tree'], GIT_DIFF_TIMEOUT_MS);
    if (!inside.ok || inside.stdout.trim() !== 'true') return null;

    const [branchRes, statusRes, statRes, patchRes] = [
      await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], GIT_DIFF_TIMEOUT_MS),
      await runGit(cwd, ['status', '--porcelain'], GIT_DIFF_TIMEOUT_MS),
      await runGit(cwd, ['diff', '--stat', 'HEAD'], GIT_DIFF_TIMEOUT_MS),
      await runGit(cwd, ['diff', 'HEAD'], GIT_DIFF_TIMEOUT_MS),
    ];

    const statusLines = statusRes.stdout.split('\n').filter((line) => line.trim().length > 0);
    const changedFiles = statusLines.length;
    if (changedFiles === 0) return null;

    let patch = patchRes.ok ? patchRes.stdout : '';
    for (const rel of untrackedPaths(statusRes.stdout)) {
      if (Buffer.byteLength(patch, 'utf8') >= WORKSPACE_MAX_PATCH_BYTES) break;
      const added = await runGit(cwd, ['diff', '--no-index', '/dev/null', rel], GIT_DIFF_TIMEOUT_MS);
      const text = added.stdout;
      if (!text || text.includes('Binary files')) continue;
      patch += text;
    }

    return {
      branch: branchRes.ok ? branchRes.stdout.trim() : '',
      changedFiles,
      stat: clamp(statRes.ok ? statRes.stdout : '', WORKSPACE_MAX_STAT_BYTES),
      patch: clamp(patch, WORKSPACE_MAX_PATCH_BYTES),
    };
  } catch (err) {
    log.warn('[LocalHarness] workspace diff collection failed:', err);
    return null;
  }
}
