/**
 * Per-session workspace management.
 *
 * Ephemeral workspaces: isolated directory under {dataDir}/workspaces/{key}, the key being the
 * run's session store key (its cwd stays the same from turn to turn) or its session id.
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
import { childDir } from "./safe-id.js";

import { createLogger } from "./logger.js";
const log = createLogger("workspace");

// ---------------------------------------------------------------------------
// Ephemeral workspaces (non-repo sessions)
// ---------------------------------------------------------------------------

function workspacesRoot(): string {
  return path.join(PATHS.dataDir, "workspaces");
}

export function workspacePath(key: string): string {
  return childDir(workspacesRoot(), key);
}

/** Runs using each workspace on this pod: a conversation's next run can start while the last one ends. */
const users = new Map<string, number>();

/**
 * Containment check for the caller-supplied `cwd` of a run, sent to /run or queued.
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
  await touch(dir);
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

/** The sweep goes by when a workspace was last in use, not by its last new file. */
async function touch(dir: string): Promise<void> {
  const now = new Date();
  await utimes(dir, now, now).catch(() => {});
}

/** Delete a workspace no run holds. Moved aside first, in one step, so a run that starts meanwhile gets its own. */
async function remove(name: string): Promise<void> {
  const gone = path.join(workspacesRoot(), `.gone-${randomUUID()}`);
  renameSync(workspacePath(name), gone);
  await rm(gone, { recursive: true, force: true });
}

/**
 * Give up a run's hold on its workspace. A one-off run's goes with it; a conversation's stays, since
 * its next turn may use a file saved in this one, and sweepWorkspaces deletes it once it is idle.
 */
export async function releaseWorkspace(key: string, { oneOff }: { oneOff: boolean }): Promise<void> {
  try {
    if (!oneOff) await touch(workspacePath(key)); // while still held: the sweep goes by its age
    const left = (users.get(key) ?? 1) - 1;
    if (left > 0) users.set(key, left);
    else users.delete(key);
    if (oneOff && left <= 0) await remove(key);
  } catch (err) {
    log.warn(`[workspace] Failed to release the workspace of ${key}:`, err);
  }
}

/** Synchronous, so that no run can take or release the workspace between this check and the move aside. */
function ageOf(dir: string): number {
  return Date.now() - (statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
}

/** Delete workspaces no run holds and none has used for `maxAgeMs`. */
export async function sweepWorkspaces(maxAgeMs: number): Promise<void> {
  const root = workspacesRoot();
  for (const name of await readdir(root).catch(() => [] as string[])) {
    try {
      if (!users.has(name) && ageOf(path.join(root, name)) > maxAgeMs) await remove(name);
    } catch (err) {
      log.warn(`[workspace] Failed to delete ${name}:`, err);
    }
  }
}
