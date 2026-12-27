/**
 * Workspaces: a run's working folder, {dataDir}/workspaces/{key}. The key is the conversation's
 * session key, so that its next turn finds what this one saved, or the run's own id for a run
 * without a conversation.
 *
 * NOTE: host-side repo cloning/worktrees were removed. Repositories are now
 * cloned and operated on entirely inside the sandbox (sbx). The previous
 * `git clone --bare ${repoUrl}` path interpolated a request-controlled value
 * straight into a `/bin/sh -c` command (RCE); there is no longer any host
 * process that touches a caller-supplied repo URL.
 */

import { randomUUID } from "node:crypto";
import { renameSync, statSync } from "node:fs";
import { mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { PATHS } from "./config.js";

import { createLogger } from "./logger.js";
const log = createLogger("workspace");

/** An idle folder is kept this long: longer than a question or an approval can wait (24 h) and than any run. */
const IDLE_MS = 48 * 3_600_000;

/** How many runs on this pod use each workspace: a conversation's next run can start while the last one ends. */
const users = new Map<string, number>();

function workspacesRoot(): string {
  return path.join(PATHS.dataDir, "workspaces");
}

export function workspacePath(key: string): string {
  if (!key || /[/\\\0]|^\.\.?$/.test(key)) throw new Error("not a workspace's name");
  return path.join(workspacesRoot(), key);
}

/**
 * Containment check for the caller-supplied `cwd` field on /run.
 *
 * The cwd becomes the agent's working directory AND the root that
 * contextFiles/attachments are written under, so accepting it verbatim is an
 * arbitrary-host-write primitive for anyone holding the S2S key. Only roots
 * explicitly allowlisted via XYNE_CLAW_ALLOWED_CWD_ROOTS (comma-separated
 * absolute paths) are accepted.
 *
 * The ephemeral workspaces root is deliberately NOT allowed: every session's
 * own workspace is a sibling under it, so accepting a path there would let one
 * run read and write another session's files. Sessions get their workspace
 * from workspacePath(), never from a caller-supplied cwd.
 */
const ALLOWED_CWD_ROOTS: readonly string[] = (process.env["XYNE_CLAW_ALLOWED_CWD_ROOTS"] ?? "")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean)
  .map((p) => path.resolve(p));

export function isAllowedCwd(raw: string): boolean {
  if (!path.isAbsolute(raw)) return false;
  const resolved = path.resolve(raw);
  for (const root of ALLOWED_CWD_ROOTS) {
    if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) return true;
  }
  return false;
}

/** The workspace for `key`, held until releaseWorkspace. */
export async function createWorkspace(key: string): Promise<string> {
  const dir = workspacePath(key);
  users.set(key, (users.get(key) ?? 0) + 1);
  await mkdir(dir, { recursive: true });
  // Its age counts from this start too: if this process stops before the release, the next one's sweep keeps it.
  await utimes(dir, new Date(), new Date()).catch(() => {});
  log.info(`[workspace] Created ${dir}`);
  return dir;
}

function sanitizeRelativePath(input: string): string {
  const rawSegments = input.split(/[/\\]+/);
  const cleaned: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === "." || seg === "..") continue;
    const safe = seg.replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!safe) continue;
    cleaned.push(safe);
  }
  if (cleaned.length === 0) return ".context/attached-context.md";
  if (cleaned[0] !== ".context") cleaned.unshift(".context");
  return cleaned.join("/");
}

export interface WorkspaceBinaryFile {
  /** Relative path under .context/ (already namespaced — same sanitizer as text). */
  path: string;
  data: Buffer;
}

/**
 * Write raw binary blobs under .context/: only a /record-skill recording, staged for its
 * sandbox analyzer. Path traversal is refused (sanitizeRelativePath).
 */
export async function writeWorkspaceBinaryFiles(baseDir: string, files: WorkspaceBinaryFile[]): Promise<string[]> {
  const root = path.resolve(baseDir);
  const written: string[] = [];

  for (const file of files) {
    const safeRelative = sanitizeRelativePath(file.path);
    const destination = path.resolve(root, safeRelative);
    if (!destination.startsWith(`${root}${path.sep}`)) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, file.data);
    written.push(safeRelative);
  }

  return written;
}

/** Delete a folder no run holds. Moved aside first, in the same step as the caller's check, so a run that starts now makes its own. */
async function removeFolder(dir: string): Promise<void> {
  const gone = path.join(path.dirname(dir), `.gone-${randomUUID()}`);
  try {
    renameSync(dir, gone);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  await rm(gone, { recursive: true, force: true });
}

/**
 * Give up a run's hold on its workspace. A run without a conversation (`oneOff`) takes it along; a
 * conversation's stays for its next turn, until sweepWorkspaces finds it idle.
 */
export async function releaseWorkspace(key: string, { oneOff }: { oneOff: boolean }): Promise<void> {
  try {
    const dir = workspacePath(key);
    // Its age counts from now. While still held, so that no sweep comes between.
    if (!oneOff) await utimes(dir, new Date(), new Date()).catch(() => {});
    const left = (users.get(key) ?? 1) - 1;
    if (left > 0) users.set(key, left);
    else users.delete(key);
    if (oneOff && left <= 0) await removeFolder(dir);
  } catch (err) {
    log.warn(`[workspace] Failed to release the workspace of ${key}:`, err);
  }
}

/** Delete a cleared conversation's workspace, unless a run here holds it (then the sweep does, once it is idle). */
export async function deleteIdleWorkspace(key: string): Promise<void> {
  if (users.has(key)) return;
  await removeFolder(workspacePath(key)).catch((err: unknown) => log.warn(`[workspace] Failed to delete the workspace of ${key}:`, err));
}

/** Delete the folders in `root` that are older than `maxAgeMs` and that `held` doesn't name. */
async function sweep(root: string, maxAgeMs: number, held: (name: string) => boolean): Promise<void> {
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const dir = path.join(root, name);
    try {
      // `.gone-`: what a process that stopped left of a delete. Checked and moved aside with no await between.
      const old = name.startsWith(".gone-") || Date.now() - statSync(dir).mtimeMs > maxAgeMs;
      if (old && !held(name)) await removeFolder(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn(`[workspace] Failed to delete ${dir}:`, err);
    }
  }
}

/** Delete what no run has used for IDLE_MS: workspaces, unless a run here holds one, and skills folders whose run stopped before it deleted them. */
export async function sweepRunFolders(): Promise<void> {
  await sweep(workspacesRoot(), IDLE_MS, (key) => users.has(key));
  await sweep(path.join(PATHS.dataDir, "session-skills"), IDLE_MS, () => false);
}
