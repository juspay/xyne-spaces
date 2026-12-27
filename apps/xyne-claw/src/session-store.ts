/**
 * Persistent session storage.
 *
 * Sessions are stored as directories under {dataDir}/sessions/{conversationId}/
 * Each directory contains the pi-coding-agent JSONL session file.
 * Sessions older than SESSION_TTL_HOURS are archived to object storage
 * (storage.ts) and then removed from PVC.
 *
 * On cold load (`restoreSessionFromArchive`), the dir is lazy-fetched from
 * GCS so a thread that's been silent past TTL can still resume.
 *
 * Archive failure semantics: STRICT — if the upload fails for ANY reason
 * (GCS down, no credentials, transient error), the local dir is NOT
 * deleted. Next sweep retries. This trades PVC headroom for zero data loss.
 */

import { cp, mkdir, readdir, rename, stat, statfs, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { existsSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PATHS } from "./config.js";
import { gcsRestoreSessionToDisk, gcsUploadSessionFromDisk, gcsDeleteSession, gcsDeleteOlderMarks, gcsDeleteSessionFiles, gcsMarkSessionCleared, gcsSessionClearedAt, gcsDeleteDebugRuns, gcsDeleteDebugIndex, gcsSessionUpdatedAt, gcsUploadDebugObject, gcsUploadDebugRunWithRetries, gcsPutDebugIndex, gcsDirectConfigured, gcsListSessionObjects, hasSessionArchive, putInPlace, type SessionDiskFile } from "./storage.js";
import { indexObjectName, listRunDirs, packRun, packedRunObjectName, readRun, runFileNameFor, toV1Snapshot, type RunHeader } from "./debug/index.js";
import { metric } from "./metrics.js";

import { createLogger } from "./logger.js";
import { createdSince, fromBeforeClear, keptAfterClear, transcriptCreatedAt } from "./session-cleared.js";
import { branchSealedSession, currentTranscript, newTranscriptPath, readSealedLines, SEALED_SESSION_EXT } from "./sealed-session.js";
import { resealSessionDir } from "./sealed-transfer.js";
import { sweepRunFolders } from "./workspace.js";
const log = createLogger("session-store");

// Local session dirs are a CACHE, not the system of record: every run flushes
// to GCS before releasing the conversation lock, and ensureFreshSession
// restores on resume (any pod). The TTL therefore only trades disk footprint
// against a GCS restore download on cold resume. The old 7-day default made
// every pod hold a week of every session it touched (ENOSPC, 2026-06-12);
// a few hours keeps active threads warm without the pile-up.
const SESSION_TTL_HOURS = Number(process.env["SESSION_TTL_HOURS"] ?? 6);
const SESSION_TTL_MS = SESSION_TTL_HOURS * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 15 * 60 * 1000; // 15 min — also the disk-pressure check cadence
const ARCHIVE_RETRY_ATTEMPTS = Math.max(1, Number(process.env["SESSION_ARCHIVE_RETRY_ATTEMPTS"] ?? 3));
const ARCHIVE_RETRY_BACKOFF_MS = Math.max(0, Number(process.env["SESSION_ARCHIVE_RETRY_BACKOFF_MS"] ?? 1_000));
const RESTORE_ATTEMPTS = 3;
const RESTORE_BACKOFF_MS = Math.max(0, Number(process.env["SESSION_RESTORE_RETRY_BACKOFF_MS"] ?? 500));
// Disk-pressure backstop: when the sessions volume crosses the high-water
// mark, evict least-recently-used idle sessions (archive-then-delete, same
// strictness as the TTL path) until usage drops below the low-water mark —
// regardless of TTL. Makes ENOSPC structurally unreachable under burst load.
const DISK_HIGH_WATER_PCT = Number(process.env["SESSION_DISK_HIGH_WATER_PCT"] ?? 80);
const DISK_LOW_WATER_PCT = Number(process.env["SESSION_DISK_LOW_WATER_PCT"] ?? 70);
const SESSIONS_PVC_FALLBACK = (process.env["SESSIONS_PVC_FALLBACK"] ?? "true").toLowerCase() !== "false";
const SESSIONS_PVC_FALLBACK_DIR = process.env["SESSIONS_PVC_FALLBACK_DIR"] ?? "/pvc-sessions";
log.warn(`[session-store] PVC fallback mode=${SESSIONS_PVC_FALLBACK ? "enabled" : "disabled"} dir=${SESSIONS_PVC_FALLBACK_DIR}`);

function sessionsRoot(): string {
  return path.join(PATHS.dataDir, "sessions");
}

/** Get the session directory for a conversationId: one folder right under the sessions root. */
export function sessionDir(conversationId: string): string {
  if (/[/\\\0]|^\.\.?$/.test(conversationId)) throw new Error("not a session's name");
  return path.join(sessionsRoot(), conversationId);
}

/** Debug artifacts are stored under the session dir so they archive/restore with the session. */
export function sessionDebugDir(conversationId: string): string {
  return path.join(sessionDir(conversationId), "debug");
}

/**
 * Base dir under which over-large tool results are offloaded (see
 * tool-output.ts `promoteIfOversized`). Prefer the PERSISTENT session dir: it
 * survives the per-run ephemeral workspace teardown, is archived to GCS and
 * restored on resume / cross-pod, and shares the same host mount the sandbox
 * sees — so the agent can still `read`/`grep` an offloaded file on a later
 * turn. Falls back to the ephemeral workspace only for conversation-less
 * (in-memory) runs where there is no session dir.
 */
export function toolOutputBaseDir(conversationId: string | undefined, workspaceDir: string): string {
  return conversationId ? sessionDir(conversationId) : workspaceDir;
}

/** Check if a persistent session exists for this conversationId */
export function hasSession(conversationId: string): boolean {
  return existsSync(sessionDir(conversationId));
}

/** Ensure the session directory exists */
export async function ensureSessionDir(conversationId: string): Promise<string> {
  const dir = sessionDir(conversationId);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Ensure the per-session debug artifact directory exists. */
export async function ensureSessionDebugDir(conversationId: string): Promise<string> {
  const dir = sessionDebugDir(conversationId);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Mirrors the marker `RunStore.markUploaded` writes (debug/store.ts). */
const DEBUG_UPLOADED_MARKER = ".uploaded";

/** `<storeKey>.stale-<ts>` and friends are parked copies of a real session dir. */
function storeKeyForSessionDirName(name: string): string {
  const m = /\.(?:stale|restore|resealing|pvc|tmp)-[0-9a-f]+$/.exec(name);
  return m ? name.slice(0, m.index) : name;
}

/**
 * Conversation ids a run is discoverable by: the RAW Spaces conversation id
 * (what the debugger asks with) and the session key (`conversationId` on the
 * header). Deduped and order-stable — raw first, because that is the lookup
 * that matters if only one marker write survives.
 */
function indexConvIdsForHeader(header: RunHeader): string[] {
  const ids = [header.rawConversationId, header.conversationId].filter((v): v is string => !!v);
  return [...new Set(ids)];
}

/**
 * Lift this pod's un-uploaded debug runs off a session dir that is about to be
 * destroyed. Returns how many made it to GCS.
 *
 * Eviction, the stale-local rollback and snapshot overwrites all delete a
 * session dir outright — taking `debug/runs/**` with it. A run whose own finish
 * path could not reach GCS (no `.uploaded` marker) existed ONLY there, so those
 * deletes were silently the end of the trace. This re-attempts the same two
 * uploads the finish path does plus the discovery marker, which also indexes a
 * run that was never indexed because GCS was down at run start.
 *
 * Best-effort by construction: a destructive caller must not be blocked by a
 * storage outage, so nothing here throws.
 */
export async function salvageDebugRuns(sessionDirPath: string): Promise<number> {
  let runDirs: string[];
  try {
    runDirs = await listRunDirs(path.join(sessionDirPath, "debug"));
  } catch {
    return 0;
  }

  let salvaged = 0;
  for (const runDir of runDirs) {
    try {
      if (existsSync(path.join(runDir, DEBUG_UPLOADED_MARKER))) continue;
      const run = await readRun(runDir);
      if (!run) {
        metric.count("debug_salvage", { result: "unreadable" });
        continue;
      }
      // The header owns the storeKey it was written under; the dir name is only
      // a fallback for a header torn before that field landed.
      const runId = run.header.runId || path.basename(runDir);
      const storeKey = run.header.storeKey || storeKeyForSessionDirName(path.basename(sessionDirPath));
      const v1 = Buffer.from(JSON.stringify(toV1Snapshot(run)), "utf8");
      const uploadedV1 = await gcsUploadDebugRunWithRetries(storeKey, runFileNameFor(runId), v1);
      const packed = await packRun(runDir);
      const uploadedPacked = packed
        ? await gcsUploadDebugObject(`${storeKey}/${packedRunObjectName(runId)}`, packed)
        : false;
      if (!uploadedV1 && !uploadedPacked) {
        metric.count("debug_salvage", { result: "upload_failed" });
        log.warn(`[session-store] debug salvage could not upload run ${runId} (${storeKey})`);
        continue;
      }
      // Index only once something is there to point at: a marker for an object
      // that never landed turns "no trace" into a broken row in the drawer.
      // Both ids, exactly as the start-of-run marker does (agent.ts): the
      // debugger asks by the RAW conversation id, while `conversationId` is the
      // session key, and indexing only one leaves the run unfindable by the
      // other.
      for (const convId of indexConvIdsForHeader(run.header)) {
        await gcsPutDebugIndex(indexObjectName(convId, runId, storeKey));
      }
      // The dir usually dies right after this, but the stale-local rollback can
      // put it back — the marker stops the next salvage re-uploading it.
      await writeFile(path.join(runDir, DEBUG_UPLOADED_MARKER), "").catch(() => {});
      salvaged++;
      metric.count("debug_salvage", { result: "uploaded" });
    } catch (err) {
      metric.count("debug_salvage", { result: "error" });
      log.warn(`[session-store] debug salvage failed for ${runDir}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (salvaged > 0) {
    log.info(`[session-store] Salvaged ${salvaged} debug run(s) from ${path.basename(sessionDirPath)}`);
  }
  return salvaged;
}

/** The time of a clear: now, but later than the last one and than every transcript it ends, one from a pod whose clock is ahead too. */
async function clearTime(conversationId: string): Promise<Date> {
  const [last, archived, local] = await Promise.all([
    gcsSessionClearedAt(conversationId),
    gcsListSessionObjects(conversationId),
    listSessionFiles(sessionDir(conversationId)).catch(() => []),
  ]);
  if (hasSessionArchive && (last === null || !archived)) throw new Error(`session ${conversationId} could not be marked as cleared`);
  const ended = [...(archived ?? []), ...local].map((f) => transcriptCreatedAt(f.path) ?? 0);
  return new Date(ended.reduce((at, t) => Math.max(at, t + 1), Math.max(Date.now(), (last ?? 0) + 1)));
}

/** Delete a specific session — BOTH the local dir AND the GCS archive.
 *  Deleting only local disk left the GCS snapshot behind, so the next message
 *  resumed the archived session from storage — making `/clear` unable to rescue
 *  a poisoned thread (prod 2026-08-24: an unsupported image block kept 400-ing
 *  every provider through `/clear` because the archive was re-restored).
 *  What was there before then isn't used again from any copy (session-cleared.ts).
 *  Throws when the session could not be marked, and then nothing is deleted, or when something of
 *  the archive is left, which isn't used again. */
export async function deleteSession(conversationId: string): Promise<void> {
  const clearedAt = await clearTime(conversationId);
  // Marked first: without the mark nothing is touched, and with it no pod uses its copy or what is
  // left of the archive, whatever fails below.
  if (!(await gcsMarkSessionCleared(conversationId, clearedAt))) throw new Error(`session ${conversationId} could not be marked as cleared`);
  if (activeSessions.has(conversationId)) lastClears.set(conversationId, clearedAt.getTime());
  // Before the archive, so that a run starting while that goes makes its own folder and keeps it.
  // Moved aside, because a file written into it meanwhile would make the delete fail.
  const dir = sessionDir(conversationId);
  const transcript = await currentTranscript(dir).catch(() => null);
  if (transcript && createdSince(transcript, clearedAt.getTime())) {
    await dropClearedFiles(dir, clearedAt.getTime()); // a run began a new session here while the mark was written
  } else {
    const doomed = `${dir}.stale-${Date.now()}`;
    await rename(dir, doomed).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
    });
    await rm(doomed, { recursive: true, force: true }).catch(() => {}); // the sweep deletes what is left
  }
  const done = (await gcsDeleteSession(conversationId, clearedAt)) !== "failed";
  await gcsDeleteOlderMarks(conversationId, clearedAt);
  // Debug runs live under their OWN GCS prefix, not inside the session archive,
  // so clearing a session used to leave its traces behind indefinitely.
  try {
    const removed = await gcsDeleteDebugRuns(conversationId);
    if (removed > 0) log.info(`[session-store] Deleted ${removed} GCS debug object(s) for ${conversationId}`);
  } catch (err) {
    log.warn(`[session-store] GCS debug delete failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
  }
  // ...and the discovery markers that point AT those objects. Deleting only the
  // objects left the `_index/<convId>/` markers behind, so discovery kept
  // listing runs whose payload was gone — phantom rows that 404 on open.
  try {
    let removed = 0;
    for (const convId of candidateIndexConvIds(conversationId)) {
      removed += await gcsDeleteDebugIndex(convId, conversationId);
    }
    if (removed > 0) log.info(`[session-store] Deleted ${removed} GCS debug marker(s) for ${conversationId}`);
  } catch (err) {
    log.warn(`[session-store] GCS debug index delete failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
  }
  if (!done) throw new Error(`session ${conversationId} is not fully deleted from storage`);
  log.info(`[session-store] Deleted session ${conversationId}`);
}

/**
 * Conversation ids whose `_index/` folder can hold markers for this storeKey.
 *
 * A marker is written under both the raw conversation id and the session key,
 * and only the session key (= this storeKey) reaches `deleteSession` — the raw
 * id has to be recovered from it. So we derive every id shape the key can have
 * been built from and list each. Over-guessing is free: deletion matches on the
 * `~<storeKey>.json` suffix, so a candidate that was never a real conversation
 * id simply lists nothing, and one that belongs to a DIFFERENT store key of the
 * same conversation keeps its markers.
 */
function candidateIndexConvIds(storeKey: string): string[] {
  const ids = new Set<string>([storeKey]);
  // `<convId>_<slug>` — the slug is always the LAST segment (buildSandboxStoreKey).
  const bare = bareConversationIdForStoreKey(storeKey);
  for (const id of bare ? [storeKey, bare] : [storeKey]) {
    ids.add(id);
    // Digital-Twin per-user fold: `<convId>-<safeUserId>`.
    const twin = /^(.+)-[A-Za-z0-9]{1,40}$/.exec(id);
    if (twin?.[1]) ids.add(twin[1]);
    // Branch sessions: `<convId>__branch__<assistantId>`.
    const branch = id.indexOf("__branch__");
    if (branch > 0) ids.add(id.slice(0, branch));
  }
  return [...ids];
}

/**
 * Per-run trace dirs, relative to the session dir. Excluded from the session
 * archive: `debug/runs/**` is append-only and grows for the life of the thread,
 * so archiving it makes every ~30s checkpoint re-upload every PRIOR run's
 * events.jsonl and blobs.jsonl — unbounded duplicated work, and the same cost
 * profile that filled a pod's disk (prod ENOSPC 2026-06-12).
 *
 * Nothing is lost: each run has its OWN durable home under
 * `claw-debug-runs/<storeKey>/` (written at finish, and by `salvageDebugRuns`
 * before any path that destroys a session dir), and the read path resolves runs
 * from there when the PVC copy is gone. The small v1 artifacts that sit
 * alongside it — `debug/debug-session.json`, `debug/debug-events.json`,
 * `debug/subagents-*.json` — are rewritten in place, not accumulated, and stay
 * in the archive.
 */
const ARCHIVE_EXCLUDED_DIR = "debug/runs";

/**
 * Walk a session dir and list every regular file (path + size, NO contents).
 * The upload streams from these, so file contents are never all in memory.
 */
async function listSessionFiles(dir: string): Promise<SessionDiskFile[]> {
  const out: SessionDiskFile[] = [];
  async function walk(current: string, prefix: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const e of entries) {
      const abs = path.join(current, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (rel === ARCHIVE_EXCLUDED_DIR) continue;
        await walk(abs, rel);
      } else if (e.isFile()) {
        const s = await stat(abs);
        out.push({ path: rel, absPath: abs, sizeBytes: s.size, mtimeMs: s.mtimeMs });
      }
    }
  }
  await walk(dir, "");
  return out;
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function sessionSizeBytes(files: SessionDiskFile[]): number {
  return files.reduce((sum, f) => sum + f.sizeBytes, 0);
}

function bareConversationIdForStoreKey(storeKey: string): string | null {
  const i = storeKey.lastIndexOf("_");
  if (i <= 0 || i >= storeKey.length - 1) return null;
  return storeKey.slice(0, i);
}

function isActiveSessionOrBareSpillDir(name: string): boolean {
  if (activeSessions.has(name)) return true;
  for (const active of activeSessions) {
    if (bareConversationIdForStoreKey(active) === name) return true;
  }
  return false;
}

/**
 * Upload a single session's files to object storage. Returns true on success. On
 * any failure, returns false — the caller MUST leave the local dir intact.
 */
interface ArchiveSessionOptions {
  createOnly?: boolean;
  /** Leave out files the archive holds a newer copy of (another pod has run the session since) and
   *  those from before the session was cleared. */
  onlyNewer?: boolean;
}

/**
 * `files` without those the archive has a newer copy of and those from before a clear. Null when storage can't say.
 * A transcript only grows: while a run here holds the session, a longer one is newer whatever the dates say
 * (it can be written to while a checkpoint of it uploads), and one that isn't longer has nothing new unless its date is later.
 */
async function newerThanArchive(conversationId: string, files: SessionDiskFile[]): Promise<SessionDiskFile[] | null> {
  const [archived, clearedAt] = await Promise.all([gcsListSessionObjects(conversationId), gcsSessionClearedAt(conversationId)]);
  if (!archived || clearedAt === null) return null;
  const saved = new Map(archived.map((o) => [o.path, o]));
  const held = isActiveSessionOrBareSpillDir(conversationId);
  return keptAfterClear(files.map((f) => ({ ...f, updatedMs: f.mtimeMs })), clearedAt).filter((f) => {
    const copy = saved.get(f.path);
    if (copy && f.path.endsWith(SEALED_SESSION_EXT) && f.sizeBytes <= copy.sizeBytes && f.mtimeMs <= copy.updatedMs) return false;
    return !copy || copy.updatedMs <= f.mtimeMs + FRESHNESS_SKEW_MS || (held && f.path.endsWith(SEALED_SESSION_EXT) && f.sizeBytes > copy.sizeBytes);
  });
}

async function archiveSessionDirToGcs(
  conversationId: string,
  options: ArchiveSessionOptions = {},
): Promise<boolean> {
  const started = Date.now();
  const dir = sessionDir(conversationId);
  if (!existsSync(dir)) return true; // already gone, treat as archived

  let diskFiles: SessionDiskFile[];
  try {
    diskFiles = await listSessionFiles(dir);
  } catch (err) {
    metric.count("session_archive", { result: "fail", path: "read", reason: "list_error" });
    log.warn(`[session-store] Failed to list session ${conversationId} for archive:`, err);
    return false;
  }
  if (options.onlyNewer) {
    const newer = await newerThanArchive(conversationId, diskFiles);
    if (!newer) {
      metric.count("session_archive", { result: "fail", path: "gcs", reason: "archive_check_failed" });
      return false;
    }
    diskFiles = newer;
  } else {
    // A run can outlast a /clear of its session. When storage can't say, its turn is saved all the same.
    const clearedAt = await gcsSessionClearedAt(conversationId);
    if (clearedAt) diskFiles = keptAfterClear(diskFiles.map((f) => ({ ...f, updatedMs: f.mtimeMs })), clearedAt);
    // Of its subagents' transcripts, one per call, only those that grew: saved again each time, they would
    // slow every save and make the archive look newer than this copy.
    const ofSubagent = (f: SessionDiskFile) => f.path.startsWith("subagents/");
    if (diskFiles.some(ofSubagent)) {
      const saved = new Map((await gcsListSessionObjects(conversationId))?.map((o) => [o.path, o]));
      diskFiles = diskFiles.filter((f) => {
        const copy = saved.get(f.path);
        return !ofSubagent(f) || !copy || copy.sizeBytes !== f.sizeBytes || copy.updatedMs < f.mtimeMs;
      });
    }
  }
  if (diskFiles.length === 0) return true; // nothing to archive

  // The transcript goes first, alone, and the rest only once it is saved. ensureFreshSession takes an
  // archive newer than the local copy for another pod's: small files saved without the transcript
  // would make the next turn restore the old transcript over the unsaved one.
  const transcript = await currentTranscript(dir);
  const first = diskFiles.filter((f) => f.absPath === transcript);
  const rest = diskFiles.filter((f) => f.absPath !== transcript);
  const upload = (files: SessionDiskFile[]): Promise<boolean> =>
    gcsUploadSessionFromDisk(conversationId, files, options.createOnly ? { createOnly: true } : {});
  if ((first.length === 0 || (await upload(first))) && (rest.length === 0 || (await upload(rest)))) {
    metric.count("session_archive", { result: "ok", path: "gcs" });
    metric.observe("session_archive_duration_ms", Date.now() - started, {
      result: "ok",
      path: "gcs",
      files: diskFiles.length,
      bytes: sessionSizeBytes(diskFiles),
    });
    log.info(`[session-store] Archived ${conversationId} (${diskFiles.length} files, direct GCS)`);
    return true;
  }

  const reason = options.createOnly ? "create_only_failed" : "upload_failed";
  metric.count("session_archive", { result: "fail", path: "gcs", reason });
  log.warn(`[session-store] Archive failed for ${conversationId}: ${reason}`);
  return false;
}

async function archiveBareSpillDirWithRetries(
  storeKey: string,
  attempts: number,
  options: ArchiveSessionOptions = {},
): Promise<boolean> {
  const bareConversationId = bareConversationIdForStoreKey(storeKey);
  if (!bareConversationId) return true;
  if (!existsSync(sessionDir(bareConversationId))) return true;

  let lastAttempt = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    lastAttempt = attempt;
    // A run doesn't look at this folder's freshness, so it may be older than the archive or a clear.
    const ok = await archiveSessionDirToGcs(bareConversationId, { ...options, onlyNewer: true });
    if (ok) return true;
    if (attempt < attempts) {
      await sleep(ARCHIVE_RETRY_BACKOFF_MS * attempt);
    }
  }
  metric.count("session_spill_archive_failed", { conversationId: bareConversationId, storeKey, attempts: lastAttempt });
  log.warn(`[session-store] Bare spill archive failed for ${storeKey} companion ${bareConversationId}; leaving spill dir on disk`);
  return false;
}

export async function archiveSessionToGcs(
  conversationId: string,
  options: ArchiveSessionOptions = {},
): Promise<boolean> {
  const ok = await archiveSessionDirToGcs(conversationId, options);
  if (ok) {
    await archiveBareSpillDirWithRetries(conversationId, 1, options);
  }
  return ok;
}

export async function archiveSessionToGcsWithRetries(
  conversationId: string,
  attempts = ARCHIVE_RETRY_ATTEMPTS,
  options: ArchiveSessionOptions = {},
): Promise<boolean> {
  let lastAttempt = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    lastAttempt = attempt;
    const ok = await archiveSessionDirToGcs(conversationId, options);
    if (ok) {
      await archiveBareSpillDirWithRetries(conversationId, 1, options);
      return true;
    }
    if (attempt < attempts) {
      await sleep(ARCHIVE_RETRY_BACKOFF_MS * attempt);
    }
  }
  metric.count("session_archive_failed", { conversationId, attempts: lastAttempt });
  log.error(`session_archive_failed conversationId=${conversationId} attempts=${lastAttempt}`);
  return false;
}

export type SessionRestoreOutcome = "restored" | "missing" | "failed";

async function restoreBareSpillFromPvcFallback(storeKey: string): Promise<void> {
  const bareConversationId = bareConversationIdForStoreKey(storeKey);
  if (!bareConversationId) return;
  const source = path.join(SESSIONS_PVC_FALLBACK_DIR, bareConversationId);
  const local = sessionDir(bareConversationId);
  if (!existsSync(source) || existsSync(local)) return;

  const tmp = `${local}.pvc-${Date.now()}`;
  try {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    await cp(source, tmp, { recursive: true, force: false, errorOnExist: false });
    if (existsSync(local)) {
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
      return;
    }
    await rename(tmp, local);
    metric.count("session_spill_pvc_fallback_hit", { conversationId: bareConversationId, storeKey });
    log.error(`session_spill_pvc_fallback_hit conversationId=${bareConversationId} storeKey=${storeKey} source=${source}`);
    const healed = await archiveSessionToGcsWithRetries(bareConversationId, ARCHIVE_RETRY_ATTEMPTS, { createOnly: true, onlyNewer: true });
    if (!healed) {
      log.error(`session_spill_pvc_fallback_self_heal_failed conversationId=${bareConversationId} storeKey=${storeKey}`);
    }
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    log.error(`[session-store] PVC fallback spill restore failed for ${storeKey}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function restoreFromPvcFallback(conversationId: string, keepExisting: boolean): Promise<boolean> {
  if (!SESSIONS_PVC_FALLBACK) return false;
  const local = sessionDir(conversationId);
  const source = path.join(SESSIONS_PVC_FALLBACK_DIR, path.basename(local));
  if (!existsSync(source)) return false;
  let unknown = false;
  const wasCleared = async (): Promise<boolean> => {
    const clearedAt = await gcsSessionClearedAt(conversationId);
    unknown = clearedAt === null;
    if (clearedAt === null) throw new Error(`can't tell whether ${conversationId} was cleared`);
    return clearedAt > 0;
  };
  if (await wasCleared()) return false; // the mount's copy is from before
  const tmp = `${local}.pvc-${Date.now()}`;
  try {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    await cp(source, tmp, { recursive: true, force: false, errorOnExist: false });
    if (await wasCleared()) {
      await rm(tmp, { recursive: true, force: true });
      return false;
    }
    if (!keepExisting) await salvageDebugRuns(local);
    await putInPlace(tmp, local, keepExisting);
    metric.count("session_pvc_fallback_hit", { conversationId });
    log.error(`session_pvc_fallback_hit conversationId=${conversationId} source=${source}`);
    await restoreBareSpillFromPvcFallback(conversationId);
    const healed = await archiveSessionToGcsWithRetries(conversationId, ARCHIVE_RETRY_ATTEMPTS, { createOnly: true, onlyNewer: true });
    if (!healed) {
      log.error(`session_pvc_fallback_self_heal_failed conversationId=${conversationId}`);
    }
    return true;
  } catch (err) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    log.error(`[session-store] PVC fallback restore failed for ${conversationId}: ${err instanceof Error ? err.message : String(err)}`);
    if (unknown) throw err; // not "missing": the run would start an empty session
    return false;
  }
}

async function restoreBareSpillFromArchive(storeKey: string): Promise<void> {
  const bareConversationId = bareConversationIdForStoreKey(storeKey);
  if (!bareConversationId) return;
  if (existsSync(sessionDir(bareConversationId))) return;

  const restored = await gcsRestoreSessionToDisk(bareConversationId, sessionDir(bareConversationId), { keepExisting: true });
  if (restored === "restored") {
    metric.count("session_spill_restore", { result: "ok", path: "gcs", storeKey });
    log.info(`[session-store] Restored bare spill ${bareConversationId} for ${storeKey} (direct GCS stream)`);
  } else if (restored === "missing") {
    await restoreBareSpillFromPvcFallback(storeKey);
  } else if (restored === null) {
    metric.count("session_spill_restore", { result: "fail", path: "gcs", storeKey });
    log.warn(`[session-store] Bare spill restore unavailable for ${storeKey} companion ${bareConversationId}; proceeding without spill files`);
    await restoreBareSpillFromPvcFallback(storeKey);
  }
}

/**
 * gcsRestoreSessionToDisk, tried again on a failure: there is no other copy to fall back to, and
 * a failed restore fails the run. "missing" is an answer, not a failure. Stops once storage is off.
 */
async function restoreFromGcsWithRetries(conversationId: string, keepExisting: boolean): Promise<"restored" | "missing" | null> {
  for (let attempt = 1; ; attempt++) {
    const outcome = await gcsRestoreSessionToDisk(conversationId, sessionDir(conversationId), { keepExisting });
    if (outcome !== null || attempt >= RESTORE_ATTEMPTS || !gcsDirectConfigured()) return outcome;
    log.warn(`[session-store] restore of ${conversationId} failed (attempt ${attempt}/${RESTORE_ATTEMPTS}), retrying`);
    await sleep(RESTORE_BACKOFF_MS * attempt);
  }
}

/**
 * Lazy-restore a session from GCS, or from the read-only PVC canary mount (if enabled) when GCS
 * has none. `keepExisting` is for callers without the session's lock: see restoreSessionFromArchive.
 */
export async function restoreSessionFromArchiveDetailed(
  conversationId: string,
  { keepExisting = false }: { keepExisting?: boolean } = {},
): Promise<SessionRestoreOutcome> {
  if (existsSync(sessionDir(conversationId))) {
    await restoreBareSpillFromArchive(conversationId);
    return "restored"; // already local, nothing to do
  }

  const started = Date.now();
  const direct = await restoreFromGcsWithRetries(conversationId, keepExisting);
  if (direct === "restored") {
    await restoreBareSpillFromArchive(conversationId);
    metric.count("session_restore", { result: "ok", path: "gcs" });
    metric.observe("session_restore_duration_ms", Date.now() - started, { result: "ok", path: "gcs" });
    log.info(`[session-store] Restored ${conversationId} (direct GCS stream)`);
    return "restored";
  }
  if (direct === "missing") {
    if (await restoreFromPvcFallback(conversationId, keepExisting)) {
      await restoreBareSpillFromArchive(conversationId);
      metric.count("session_restore", { result: "ok", path: "pvc_fallback" });
      metric.observe("session_restore_duration_ms", Date.now() - started, { result: "ok", path: "pvc_fallback" });
      return "restored";
    }
    metric.count("session_restore", { result: "missing", path: "gcs" });
    return "missing";
  }

  metric.count("session_restore", { result: "fail", path: "gcs" });
  log.error(`session_restore_failed conversationId=${conversationId} reason=gcs_restore_failed`);
  return "failed";
}

/**
 * Restore a session to read or copy it, without its lock. A run may restore it and start writing
 * meanwhile, so what is there by the time the download is done is kept.
 */
export async function restoreSessionFromArchive(conversationId: string): Promise<boolean> {
  return (await restoreSessionFromArchiveDetailed(conversationId, { keepExisting: true })) === "restored";
}

// ── Freshness-aware resume (multi-pod / PVC-less HA) ────────────────────────
//
// With >1 runtime pod (or local-disk-as-cache after the PVC is dropped), the
// previous turn of a conversation may have run on ANOTHER pod: this pod's
// local copy exists but is STALE, and the plain `hasSession()` check would
// happily resume from it, silently forking the conversation. GCS is the
// source of truth — the finishing pod always flushes the session to GCS
// BEFORE releasing the conversation lock (agent.ts finally block), and this
// check runs AFTER acquiring that lock, so "GCS newer than local" is a
// reliable staleness signal, not a race.
//
// Decisions (logged + metric'd, grep `[session-store] freshness` to verify
// during chaos testing):
//   fresh-start      — no local copy, no GCS archive, or both from before a clear → new conversation
//   restored-missing — no local copy, GCS archive restored (pod restart /
//                      other-pod history / post-TTL resume)
//   local-fresh      — local copy at least as new as GCS → use local
//   restored-stale   — GCS newer than local → local wiped, GCS restored
//   local-unverified — GCS unreachable → use local and log loudly
//   restore-failed   — GCS newer but restore FAILED → reject the run loudly

/** Clock-skew + write-latency margin for the local-vs-GCS comparison. */
const FRESHNESS_SKEW_MS = Number(process.env["SESSION_FRESHNESS_SKEW_MS"] ?? 2_000);

/**
 * Newest mtime across every regular file in the session dir: 0 when the dir is
 * genuinely empty, `null` when the walk FAILED.
 *
 * The two used to be one value, so "unknown" read as "empty" — and an EACCES/EIO
 * on a perfectly good session sent it down the delete-then-restore path on the
 * strength of a number we never measured. Callers must refuse to delete on null.
 */
async function localSessionUpdatedAt(conversationId: string): Promise<number | null> {
  let newest = 0;
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, { withFileTypes: true });
    for (const e of entries) {
      const p = path.join(current, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        const s = await stat(p);
        if (s.mtimeMs > newest) newest = s.mtimeMs;
      }
    }
  }
  try {
    await walk(sessionDir(conversationId));
  } catch {
    return null;
  }
  return newest;
}

export type SessionFreshness =
  | "fresh-start"
  | "restored-missing"
  | "local-fresh"
  | "restored-stale"
  | "local-unverified"
  | "restore-failed";

export class SessionRestoreStaleError extends Error {
  constructor(
    public readonly conversationId: string,
    public readonly localAt: number,
    public readonly gcsAt: number,
  ) {
    super(
      `Failed to restore newer GCS archive for ${conversationId}; refusing to run against stale local session`,
    );
    this.name = "SessionRestoreStaleError";
  }
}

export class SessionRestoreFailedError extends Error {
  constructor(public readonly conversationId: string) {
    super(`Failed to verify or restore GCS archive for ${conversationId}; refusing to start a fresh local session`);
    this.name = "SessionRestoreFailedError";
  }
}

/**
 * Make the local session dir current before a resume. Call AFTER acquiring
 * the conversation lock. Throws only for the corruption-prone case where GCS is
 * known newer than local but restore failed; that is safer than silently
 * forking a stale JSONL.
 */
export async function ensureFreshSession(conversationId: string): Promise<SessionFreshness> {
  let localAt = hasSession(conversationId) ? await localSessionUpdatedAt(conversationId) : 0;

  let decision: SessionFreshness;
  let gcsAt: number | null = null;
  let clearedAt: number | null = null;
  if (localAt) {
    const cleared = gcsSessionClearedAt(conversationId);
    [gcsAt, clearedAt] = await Promise.all([gcsSessionUpdatedAt(conversationId, cleared), cleared]);
    // Storage answers but not whether the session was cleared: a turn added to a cleared copy would be
    // lost with it. When it answers nothing at all, the run goes on with the local copy, as below.
    if (clearedAt === null && gcsAt !== null) {
      metric.count("session_freshness", { decision: "restore-failed" });
      log.error(`session_restore_failed conversationId=${conversationId} reason=clear_unknown`);
      throw new SessionRestoreFailedError(conversationId);
    }
    // Cleared on another pod since: there is no local copy.
    if (await copyCleared(sessionDir(conversationId), clearedAt)) {
      const doomed = `${sessionDir(conversationId)}.stale-${Date.now()}`;
      await rename(sessionDir(conversationId), doomed).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err; // a /clear here has just moved it
      });
      await rm(doomed, { recursive: true, force: true }).catch(() => {}); // the sweep deletes what is left
      localAt = 0;
    } else if (clearedAt) {
      await dropClearedFiles(sessionDir(conversationId), clearedAt);
      localAt = await localSessionUpdatedAt(conversationId); // as old as what is left, whoever took the others out
    }
  }
  if (localAt === null) {
    // The dir is there but unreadable. Every branch below either deletes or
    // moves it aside on the strength of that mtime, so with no mtime the only
    // safe move is to leave it alone and run against what is on disk.
    decision = "local-unverified";
    log.error(`session_restore_unverified conversationId=${conversationId} reason=local_walk_failed`);
  } else if (localAt === 0) {
    // An EMPTY local dir would short-circuit restoreSessionFromArchive
    // ("already local") — remove it so the restore actually runs.
    if (hasSession(conversationId)) {
      await rm(sessionDir(conversationId), { recursive: true, force: true }).catch(() => {});
    }
    const restore = await restoreSessionFromArchiveDetailed(conversationId).catch((): SessionRestoreOutcome => "failed");
    if (restore === "restored") {
      decision = "restored-missing";
    } else if (restore === "missing") {
      decision = "fresh-start";
    } else {
      decision = "restore-failed";
      metric.count("session_freshness", { decision });
      log.error(`session_restore_failed conversationId=${conversationId} reason=restore_failed_missing_local`);
      throw new SessionRestoreFailedError(conversationId);
    }
  } else {
    if (gcsAt === null) {
      decision = "local-unverified";
    } else if (gcsAt <= localAt + FRESHNESS_SKEW_MS) {
      decision = "local-fresh";
    } else {
      // Local is stale — the last flush came from another pod. Move it aside
      // (NOT delete) so a failed restore can roll back before rejecting.
      const dir = sessionDir(conversationId);
      const backup = `${dir}.stale-${Date.now()}`;
      try {
        await rename(dir, backup);
      } catch {
        decision = "restore-failed";
        metric.count("session_freshness", { decision });
        log.error(`session_restore_failed conversationId=${conversationId} reason=stale_local_move_failed local=${new Date(localAt).toISOString()} gcs=${new Date(gcsAt).toISOString()}`);
        throw new SessionRestoreStaleError(conversationId, localAt, gcsAt);
      }
      const restore = await restoreSessionFromArchiveDetailed(conversationId).catch((): SessionRestoreOutcome => "failed");
      if (restore === "restored") {
        const restoredAt = await localSessionUpdatedAt(conversationId);
        // An unreadable restore is "unknown", not "too old" — rolling back on it
        // would delete the copy we just fetched without ever having read it.
        if (restoredAt !== null && restoredAt + FRESHNESS_SKEW_MS < gcsAt) {
          decision = "restore-failed";
          await salvageDebugRuns(sessionDir(conversationId));
          await rm(sessionDir(conversationId), { recursive: true, force: true }).catch(() => {});
          await rename(backup, dir).catch(() => {});
          metric.count("session_freshness", { decision });
          log.error(
            `session_restore_failed conversationId=${conversationId} reason=restored_copy_stale local=${new Date(localAt).toISOString()} gcs=${new Date(gcsAt).toISOString()} restored=${restoredAt ? new Date(restoredAt).toISOString() : "none"}`,
          );
          throw new SessionRestoreStaleError(conversationId, localAt, gcsAt);
        }
        decision = "restored-stale";
        // The backup is this pod's own local copy; its debug runs are nowhere
        // else if their finish-time upload failed.
        await salvageDebugRuns(backup);
        await rm(backup, { recursive: true, force: true }).catch(() => {});
      } else if (restore === "missing" && (await copyCleared(backup, await gcsSessionClearedAt(conversationId)))) {
        // Cleared while this was downloading.
        decision = "fresh-start";
        await rm(backup, { recursive: true, force: true }).catch(() => {});
      } else {
        decision = "restore-failed";
        await rename(backup, dir).catch(() => {});
        log.error(
          `session_restore_failed conversationId=${conversationId} reason=restore_failed_stale_local local=${new Date(localAt).toISOString()} gcs=${new Date(gcsAt).toISOString()}`,
        );
        metric.count("session_freshness", { decision });
        throw new SessionRestoreStaleError(conversationId, localAt, gcsAt);
      }
    }
  }

  // Asked again after a restore, which can end long after it began.
  if (decision !== "local-fresh" && decision !== "local-unverified") {
    clearedAt = await gcsSessionClearedAt(conversationId);
    if (clearedAt === null) throw new SessionRestoreFailedError(conversationId);
  }
  // A /clear here may have come since.
  lastClears.set(conversationId, Math.max(clearedAt ?? 0, lastClearOf(conversationId)));
  log.info(
    `[session-store] freshness ${conversationId}: local=${localAt === null ? "unknown" : localAt ? new Date(localAt).toISOString() : "none"} gcs=${gcsAt !== null ? (gcsAt ? new Date(gcsAt).toISOString() : "none") : "unknown"} → ${decision}`,
  );
  metric.count("session_freshness", { decision });
  return decision;
}

// ── Per-turn checkpoint to GCS (HA) ──────────────────────────────────────────
// A live session lives only on this pod's PVC until the TTL sweep. If the pod
// is SIGTERM'd mid-run (deploy/eviction), that in-flight work is lost. To bound
// the loss to ≈one turn, we checkpoint the session dir to GCS after each
// assistant turn (`message_end`), debounced + single-flight so we don't upload
// on every token. On graceful shutdown we flush all active sessions.
const CHECKPOINT_DEBOUNCE_MS = Number(process.env["SESSION_CHECKPOINT_DEBOUNCE_MS"] ?? 30_000);

interface CheckpointState {
  lastAt: number;
  /** The checkpoint being uploaded. */
  inFlight: Promise<void> | null;
  pending: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}
const checkpointState = new Map<string, CheckpointState>();
/** conversationIds with a run currently executing on this pod. */
const activeSessions = new Set<string>();
/** When the sessions running here were last cleared (epoch ms, 0: never): their new transcripts are named later. */
const lastClears = new Map<string, number>();

export function lastClearOf(conversationId: string): number {
  return lastClears.get(conversationId) ?? 0;
}

export function markSessionActive(conversationId: string): void {
  activeSessions.add(conversationId);
}
export function markSessionIdle(conversationId: string): void {
  activeSessions.delete(conversationId);
  lastClears.delete(conversationId);
  const st = checkpointState.get(conversationId);
  if (st?.timer) clearTimeout(st.timer);
  checkpointState.delete(conversationId);
}

function runCheckpoint(conversationId: string): void {
  const st = checkpointState.get(conversationId);
  if (!st) return;
  st.pending = false;
  st.inFlight = archiveSessionToGcs(conversationId)
    .then(() => {}, () => {}) // best-effort — TTL sweep + next checkpoint retry
    .then(() => {
      st.inFlight = null;
      st.lastAt = Date.now();
      if (st.pending && checkpointState.get(conversationId) === st) scheduleSessionCheckpoint(conversationId);
    });
}

/**
 * Fire-and-forget checkpoint of a session to GCS. Debounced per conversation
 * (no more than once / CHECKPOINT_DEBOUNCE_MS) and single-flight (a checkpoint
 * requested while one is uploading coalesces into one trailing run). Never
 * throws; never blocks the caller.
 */
export function scheduleSessionCheckpoint(conversationId: string): void {
  let st = checkpointState.get(conversationId);
  if (!st) {
    st = { lastAt: 0, inFlight: null, pending: false, timer: null };
    checkpointState.set(conversationId, st);
  }
  if (st.inFlight) {
    st.pending = true;
    return;
  }
  const since = Date.now() - st.lastAt;
  if (since >= CHECKPOINT_DEBOUNCE_MS) {
    runCheckpoint(conversationId);
  } else if (!st.timer) {
    st.timer = setTimeout(() => {
      if (st) st.timer = null;
      runCheckpoint(conversationId);
    }, CHECKPOINT_DEBOUNCE_MS - since);
  }
}

/** Synchronously flush one session to GCS now (cancels any pending debounce). */
export async function flushSessionNow(conversationId: string, options: ArchiveSessionOptions = {}): Promise<boolean> {
  const st = checkpointState.get(conversationId);
  if (st?.timer) {
    clearTimeout(st.timer);
    st.timer = null;
  }
  if (st?.inFlight) {
    // It read the files earlier: finished first, it can't replace what is saved now.
    st.pending = false;
    await st.inFlight;
  }
  return archiveSessionToGcsWithRetries(conversationId, ARCHIVE_RETRY_ATTEMPTS, options).catch((err) => {
    metric.count("session_archive_failed", { conversationId, attempts: ARCHIVE_RETRY_ATTEMPTS, reason: "exception" });
    log.error(`session_archive_failed conversationId=${conversationId} attempts=${ARCHIVE_RETRY_ATTEMPTS} error=${err instanceof Error ? err.message : String(err)}`);
    return false;
  });
}

/**
 * Flush every active session to GCS, bounded by `budgetMs`. Called from the
 * SIGTERM handler so an in-flight run survives a pod replacement / eviction.
 */
export async function flushAllActiveSessions(budgetMs: number): Promise<void> {
  const ids = [...activeSessions];
  if (ids.length === 0) return;
  log.info(`[session-store] SIGTERM flush: ${ids.length} active session(s) → GCS`);
  const result = await Promise.race([
    // A run that has only just started may not have looked for a newer archive yet.
    Promise.allSettled(ids.map((id) => flushSessionNow(id, { onlyNewer: true }))),
    new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), budgetMs)),
  ]);
  if (result === "timeout") {
    metric.count("session_archive_failed", { reason: "flush_timeout", active: ids.length });
    log.error(`session_archive_failed reason=flush_timeout active=${ids.length} budgetMs=${budgetMs}`);
  }
}

/**
 * Whether this pod's copy of a session, if there is one, is still good: false when it was cleared on
 * another pod since. That copy is deleted, unless a run here holds it (its ensureFreshSession does);
 * nor is it good while a run holds it and its current transcript is from before the clear.
 * Throws when storage can't say whether the session was cleared.
 */
export async function dropClearedCopy(conversationId: string): Promise<boolean> {
  const dir = sessionDir(conversationId);
  if (!hasSession(conversationId)) return true;
  const transcript = await currentTranscript(dir);
  const clearedAt = await gcsSessionClearedAt(conversationId);
  if (clearedAt === null) throw new Error(`can't tell whether session ${conversationId} was cleared`);
  if (!(await copyCleared(dir, clearedAt))) {
    if (isActiveSessionOrBareSpillDir(conversationId)) {
      const now = await currentTranscript(dir); // a run here may have replaced it meanwhile
      return !(clearedAt && now && fromBeforeClear(now, Date.now(), clearedAt));
    }
    await dropClearedFiles(dir, clearedAt);
    return true;
  }
  // A run here may have replaced it while its files were being listed.
  if ((await currentTranscript(dir)) !== transcript) return dropClearedCopy(conversationId);
  // Checked and moved aside in one step, as in the sweep.
  if (!isActiveSessionOrBareSpillDir(conversationId)) {
    const doomed = `${dir}.stale-${Date.now()}`;
    try {
      renameSync(dir, doomed);
    } catch {
      return false; // another call has moved it
    }
    await rm(doomed, { recursive: true, force: true });
  }
  return false;
}

/** Whether all of the copy in `dir` is from before `clearedAt`; not when that is unknown (null) or the copy can't be read. */
async function copyCleared(dir: string, clearedAt: number | null): Promise<boolean> {
  if (!clearedAt) return false;
  const files = (await listSessionFiles(dir).catch(() => [])).map((f) => ({ ...f, updatedMs: f.mtimeMs }));
  return files.length > 0 && keptAfterClear(files, clearedAt).length === 0;
}

/** Delete the files of `dir` from before `clearedAt` that lie beside newer ones: no old transcript is taken for the current one, and no saved result stays. */
async function dropClearedFiles(dir: string, clearedAt: number | null): Promise<void> {
  if (!clearedAt) return;
  for (const f of await listSessionFiles(dir).catch(() => [])) {
    if (fromBeforeClear(f.path, f.mtimeMs, clearedAt)) await rm(f.absPath, { force: true });
  }
}

/** Throws when that can't be said: storage doesn't answer, or a run here still holds a copy from before a clear. */
export async function sessionExistsAnywhere(conversationId: string): Promise<boolean> {
  const root = path.resolve(sessionsRoot());
  const dir = path.resolve(root, conversationId);
  if (!dir.startsWith(root + path.sep) || path.dirname(dir) !== root) return false;
  const good = await dropClearedCopy(conversationId);
  if (existsSync(dir)) {
    if (!good) throw new Error(`session ${conversationId} was cleared and its next run is starting`);
    return true;
  }
  if ((await restoreSessionFromArchiveDetailed(conversationId, { keepExisting: true })) === "failed" && hasSessionArchive) {
    throw new Error(`can't tell whether session ${conversationId} exists`);
  }
  return existsSync(dir);
}

/** "exists": the target has a session of its own, which stays as it is. */
export type CopyOutcome = "copied" | "exists" | "failed";

/** Whether the target of a copy has a session: a transcript. Other files are what a copy that failed left. Throws when that can't be said. */
export async function hasOwnSession(conversationId: string): Promise<boolean> {
  return (await sessionExistsAnywhere(conversationId)) && !!(await currentTranscript(sessionDir(conversationId)));
}

/** Upload files of a copy, trying again after a failure as an archive does. */
async function uploadCopy(target: string, files: SessionDiskFile[]): Promise<boolean> {
  for (let attempt = 1; files.length > 0; attempt++) {
    if (await gcsUploadSessionFromDisk(target, files)) break;
    if (attempt === ARCHIVE_RETRY_ATTEMPTS) return false;
    await sleep(ARCHIVE_RETRY_BACKOFF_MS * attempt);
  }
  return true;
}

/**
 * Save the finished copy in `staging`, then put it in place: its first run may start on another pod.
 * It is dropped when the target got a session, or the source was cleared, by the time it is saved.
 */
async function publishCopy(source: string, transcript: string | undefined, target: string, staging: string): Promise<CopyOutcome> {
  const targetDir = sessionDir(target);
  const current = await currentTranscript(staging);
  const targetHasSession = async (): Promise<boolean> => {
    const [sourceCleared, targetCleared, archived] = await Promise.all([gcsSessionClearedAt(source), gcsSessionClearedAt(target), gcsListSessionObjects(target)]);
    if (sourceCleared === null || targetCleared === null || (hasSessionArchive && !archived)) throw new Error("storage can't say whether the copy is still wanted");
    if (transcript && fromBeforeClear(transcript, Date.now(), sourceCleared)) throw new Error("the source was cleared meanwhile");
    if (current && fromBeforeClear(current, Date.now(), targetCleared)) throw new Error("the target was cleared meanwhile");
    const others = (archived ?? []).filter((f) => !f.path.includes("/") && f.path.endsWith(SEALED_SESSION_EXT) && f.path !== path.basename(current ?? ""));
    return isActiveSessionOrBareSpillDir(target) || !!(await currentTranscript(targetDir)) || keptAfterClear(others, targetCleared).length > 0;
  };
  if (await targetHasSession()) return "exists";

  const files = hasSessionArchive ? await listSessionFiles(staging) : [];
  let outcome: CopyOutcome = "failed";
  try {
    // The transcript last: with it the copy is a session.
    if (!(await uploadCopy(target, files.filter((f) => f.absPath !== current))) || !(await uploadCopy(target, files.filter((f) => f.absPath === current)))) {
      log.warn(`[session-store] Copy ${target} could not be saved and was dropped`);
    } else if (await targetHasSession()) {
      outcome = "exists";
    } else {
      // A folder without a transcript is left of a copy that failed.
      const doomed = `${targetDir}.stale-${Date.now()}`;
      if (existsSync(targetDir)) await rename(targetDir, doomed);
      await rename(staging, targetDir);
      await rm(doomed, { recursive: true, force: true }).catch(() => {});
      outcome = "copied";
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw err;
    outcome = "exists"; // a run began there
  } finally {
    if (outcome !== "copied") await gcsDeleteSessionFiles(target, files.map((f) => f.path));
  }
  return outcome;
}

/**
 * Where to copy a session from; undefined when there is none. When another pod has run it since, that is
 * a download of the archive beside this pod's own copy (`temporary`, the caller deletes it).
 */
async function sourceSessionDir(conversationId: string): Promise<{ dir: string; temporary: boolean } | undefined> {
  if (!(await sessionExistsAnywhere(conversationId))) {
    log.warn(`[session-store] Cannot copy: source session not found ${conversationId}`);
    return undefined;
  }
  const dir = sessionDir(conversationId);
  if (!hasSessionArchive || isActiveSessionOrBareSpillDir(conversationId)) return { dir, temporary: false };
  const [archivedAt, localAt] = await Promise.all([gcsSessionUpdatedAt(conversationId, gcsSessionClearedAt(conversationId)), localSessionUpdatedAt(conversationId)]);
  if (archivedAt === null || localAt === null) throw new Error(`can't tell which copy of session ${conversationId} is the newest`);
  if (archivedAt <= localAt + FRESHNESS_SKEW_MS) return { dir, temporary: false };
  const download = `${dir}.restore-${randomUUID().slice(0, 8)}`;
  if ((await gcsRestoreSessionToDisk(conversationId, download)) !== "restored") throw new Error(`session ${conversationId} could not be restored`);
  return { dir: download, temporary: true };
}

/** Make a copy of `source` in a folder beside the target's with `fill` (false: nothing to copy) and publish it. */
async function copySession(
  source: string,
  target: string,
  fill: (from: string, staging: string, targetCleared: number) => Promise<boolean>,
): Promise<CopyOutcome> {
  const staging = `${sessionDir(target)}.resealing-${randomUUID().slice(0, 8)}`;
  let from: Awaited<ReturnType<typeof sourceSessionDir>>;
  try {
    from = await sourceSessionDir(source);
    if (!from) return "failed";
    const transcript = await currentTranscript(from.dir);
    const targetCleared = await gcsSessionClearedAt(target);
    if (targetCleared === null) throw new Error("can't tell whether the target was cleared");
    if (!(await fill(from.dir, staging, targetCleared))) return "failed";
    return await publishCopy(source, transcript, target, staging);
  } catch (err) {
    log.error(`[session-store] Copy failed ${source} → ${target}: ${err instanceof Error ? err.message : String(err)}`);
    return "failed";
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    if (from?.temporary) await rm(from.dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Copy the files of the session in `from` that `wanted` takes into `staging`, without those from before
 * its last clear (a run that holds the source may not have taken them out yet). Of each folder's
 * transcripts only the current one is used; it is named as new, since the target may have been cleared
 * after it was created. False when there is nothing to copy.
 */
async function copyFiles(source: string, from: string, staging: string, targetCleared: number, wanted: (file: string) => boolean): Promise<boolean> {
  const clearedAt = await gcsSessionClearedAt(source);
  if (clearedAt === null) throw new Error("can't tell whether the source was cleared");
  // Asked of the source's files: a copy's change time is new.
  const files = (await listSessionFiles(from)).map((f) => ({ ...f, updatedMs: f.mtimeMs }));
  const kept = keptAfterClear(files, clearedAt).filter((f) => wanted(f.path));
  const names = new Map<string, string>();
  for (const dir of new Set(kept.filter((f) => f.path.endsWith(SEALED_SESSION_EXT)).map((f) => path.dirname(f.absPath)))) {
    const current = await currentTranscript(dir);
    if (current) names.set(current, path.basename(newTranscriptPath(dir, randomUUID(), targetCleared)));
  }
  for (const f of kept) {
    const name = names.get(f.absPath);
    if (!name && f.path.endsWith(SEALED_SESSION_EXT)) continue;
    const to = path.join(staging, path.dirname(f.path), name ?? path.basename(f.path));
    await mkdir(path.dirname(to), { recursive: true });
    await cp(f.absPath, to);
  }
  return kept.length > 0;
}

/**
 * Start a chat's new branch (regenerate, edit): the sealed transcript's lines up to the entry
 * before the last user message are copied into the target's dir without being opened
 * (sealed-session.ts), and the turn's run writes its own user message after them. Its subagents'
 * transcripts come along whole: the branch's history names them. "failed" also when there is nothing
 * to branch from. The caller has checked that the person asked for it (/clone-session).
 */
export function branchSession(sourceConversationId: string, targetConversationId: string): Promise<CopyOutcome> {
  return copySession(sourceConversationId, targetConversationId, async (from, staging, targetCleared) => {
    const branched = await branchSealedSession(from, staging, targetCleared);
    if (branched) await copyFiles(sourceConversationId, from, staging, targetCleared, (file) => file.startsWith("subagents/"));
    if (branched) log.info(`[session-store] Branched sealed session ${sourceConversationId} → ${targetConversationId} at ${path.basename(branched)}`);
    else log.warn(`[session-store] Cannot branch: no sealed transcript with a user message in ${sourceConversationId}`);
    return !!branched;
  });
}

/**
 * Copy a whole session into another conversation, so the fork keeps every turn. A sealed session
 * opens only for its own owner: it is copied aside, every sealed file is re-sealed for the target
 * with claw-auth's transfer token and the user's device signature, `copyRefs` copies what its
 * history points at (given the name of the folder it lies in), and only then is it put in place.
 */
export function forkSession(
  sourceConversationId: string,
  targetConversationId: string,
  transferToken: string,
  deviceSignature: string,
  copyRefs: (sessionName: string) => Promise<void>,
): Promise<CopyOutcome> {
  return copySession(sourceConversationId, targetConversationId, async (from, staging, targetCleared) => {
    if (!(await copyFiles(sourceConversationId, from, staging, targetCleared, () => true))) return false;
    const moved = await resealSessionDir(staging, transferToken, deviceSignature);
    await copyRefs(path.basename(staging));
    log.info(`[session-store] Full clone ${sourceConversationId} → ${targetConversationId} (${moved} sealed files re-sealed)`);
    return true;
  });
}

/**
 * The data-plane references a session's history, and its subagents', points at (its `⟦ref:…⟧` markers). A fork
 * copies them for the new conversation (encryption-client.ts forkRefs), or its history won't open there.
 */
export async function sessionRefIds(conversationId: string): Promise<string[]> {
  const dir = sessionDir(conversationId);
  if (!existsSync(dir)) return [];
  const ids = new Set<string>();
  for (const file of await listSessionFiles(dir)) {
    // A sealed transcript, a subagent's too, lists each line's reference ids beside it (sealed-session.ts).
    if (file.path.endsWith(SEALED_SESSION_EXT)) for (const line of await readSealedLines(file.absPath)) line.meta.f?.forEach((id) => ids.add(id));
  }
  return [...ids];
}

/** Clean up sessions older than TTL — archive to GCS first, only delete on success. */
export async function cleanupSessions(): Promise<void> {
  const root = sessionsRoot();
  if (!existsSync(root)) return;

  try {
    await removeFormerCaptures();
    const entries = await readdir(root);
    const now = Date.now();
    let cleaned = 0;
    let archiveFailed = 0;
    let skippedActive = 0;

    for (const entry of entries) {
      try {
        if (!entry.includes(".stale-")) {
          const stats = await stat(path.join(root, entry));
          if (now - stats.mtimeMs <= SESSION_TTL_MS) continue;
        }
        const outcome = await disposeSessionDir(entry);
        if (outcome === "archived") cleaned++;
        else if (outcome === "archive-failed") archiveFailed++;
        else if (outcome === "skipped-active") skippedActive++;
      } catch {
        // skip unreadable entries
      }
    }

    if (cleaned > 0 || archiveFailed > 0 || skippedActive > 0) {
      log.info(`[session-store] Sweep: archived+deleted=${cleaned}, archive-failed=${archiveFailed} (left on disk for retry), skipped-active=${skippedActive}`);
    }
  } catch {
    // root dir may not exist yet
  }

  await evictForDiskPressure().catch(() => {});
}

type DisposeOutcome = "skipped-active" | "removed-stale" | "archived" | "archive-failed";

/** The files the loop watchdog used to write in `sessions/loop-watchdog`. */
const FORMER_CAPTURE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-stall\.(?:cpuprofile|report\.json|meta\.json)$/;

/** Delete them, before the folder is archived like a session. */
async function removeFormerCaptures(): Promise<void> {
  const dir = path.join(sessionsRoot(), "loop-watchdog");
  for (const file of await readdir(dir).catch(() => [] as string[])) {
    if (!FORMER_CAPTURE_RE.test(file)) continue;
    await rm(path.join(dir, file), { force: true }).catch((err: unknown) => {
      log.warn(`[session-store] Could not delete the former capture ${file}:`, err instanceof Error ? err.message : String(err));
    });
  }
}

/**
 * The single disposal action both sweeps share. Selection policy (TTL vs
 * LRU-under-pressure) stays with the callers; the invariants live here:
 * never touch a dir backing an active run, never archive `.stale-` rollback
 * debris (delete it), never delete anything that failed to archive, and never
 * archive over a newer copy (another pod's: this one ran the session earlier).
 */
async function disposeSessionDir(name: string): Promise<DisposeOutcome> {
  // A run's too: the copy its restore goes back to (`<session>.stale-<time>`), or is still downloading.
  if (isActiveSessionOrBareSpillDir(storeKeyForSessionDirName(name))) return "skipped-active";
  const dir = path.join(sessionsRoot(), name);
  if (/\.(stale|resealing|restore)-/.test(name)) {
    // Rollback debris, or what a pod that stopped left of a copy or a download, is deleted, never archived, so its debug runs get no
    // second chance from the archive path — lift them out first.
    await salvageDebugRuns(dir);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    return "removed-stale";
  }
  if (await archiveSessionToGcsWithRetries(name, ARCHIVE_RETRY_ATTEMPTS, { onlyNewer: true })) {
    // A run may have started on it during the upload. Checked and moved aside in one step, with no
    // await between: a run marks itself active before it looks for the dir, so it either stops this
    // or finds nothing here and restores the archive.
    if (isActiveSessionOrBareSpillDir(name)) return "skipped-active";
    const doomed = `${dir}.stale-${Date.now()}`;
    try {
      renameSync(dir, doomed);
    } catch {
      return existsSync(dir) ? "archive-failed" : "archived";
    }
    // The archive deliberately does NOT carry `debug/runs/**` (see
    // ARCHIVE_EXCLUDED_DIR), so a successful archive is not a second chance for
    // a run whose finish-time upload failed — lift those out before the delete.
    await salvageDebugRuns(doomed);
    await rm(doomed, { recursive: true, force: true }).catch(() => {});
    return "archived";
  }
  return "archive-failed";
}

/** Used fraction (0–100) of the filesystem holding the sessions root, or null. */
async function sessionsVolumeUsedPct(): Promise<number | null> {
  try {
    const s = await statfs(sessionsRoot());
    if (s.blocks <= 0) return null;
    return ((s.blocks - s.bfree) / s.blocks) * 100;
  } catch {
    return null;
  }
}

/**
 * Disk-pressure backstop: when the sessions volume is above the high-water
 * mark, archive+evict idle sessions LRU-first (TTL ignored) until below the
 * low-water mark. Sessions with a run in flight and entries whose archive
 * fails are skipped — same zero-data-loss strictness as the TTL sweep.
 */
async function evictForDiskPressure(): Promise<void> {
  let usedPct = await sessionsVolumeUsedPct();
  if (usedPct === null || usedPct < DISK_HIGH_WATER_PCT) return;
  log.warn(`[session-store] Disk pressure: sessions volume at ${usedPct.toFixed(1)}% (high-water ${DISK_HIGH_WATER_PCT}%) — evicting LRU sessions`);
  metric.count("session_disk_pressure", { stage: "triggered" });

  const root = sessionsRoot();
  let entries: { name: string; mtimeMs: number }[];
  try {
    const names = await readdir(root);
    entries = (
      await Promise.all(
        names.map(async (name) => {
          try {
            return { name, mtimeMs: (await stat(path.join(root, name))).mtimeMs };
          } catch {
            return null;
          }
        }),
      )
    ).filter((e): e is { name: string; mtimeMs: number } => e !== null);
  } catch {
    return;
  }
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first

  let evicted = 0;
  let skipped = 0;
  for (const entry of entries) {
    usedPct = await sessionsVolumeUsedPct();
    if (usedPct === null || usedPct <= DISK_LOW_WATER_PCT) break;
    // One folder that can't be handled doesn't end the sweep.
    const outcome = await disposeSessionDir(entry.name).catch(() => "archive-failed" as const);
    if (outcome === "archived") evicted++;
    else if (outcome === "skipped-active" || outcome === "archive-failed") skipped++;
  }
  metric.count("session_disk_pressure", { stage: "done" });
  log.warn(
    `[session-store] Disk pressure: evicted=${evicted}, skipped=${skipped}, volume now ${usedPct === null ? "unknown" : `${usedPct.toFixed(1)}%`}`,
  );
}

/** Start periodic cleanup */
export function startSessionCleanup(): void {
  const clean = () => {
    cleanupSessions().catch(() => {});
    sweepRunFolders().catch(() => {});
  };
  // Run once on startup, then periodically
  clean();
  setInterval(clean, CLEANUP_INTERVAL_MS).unref();
}
