/**
 * Direct object-storage access for session archive/restore.
 *
 * The runtime archives and restores sessions here itself, never through claw-auth: a
 * claw-auth rollout must not stop SIGTERM'd runs from being checkpointed (prod incident
 * 2026-06-09), and no claw-auth route hands one pod another conversation's session files.
 *
 * Storage goes through the shared @xyne/storage provider factory — GCS or S3
 * selected by STORAGE.provider (STORAGE_PROVIDER env), same as claw-auth and
 * the Spaces backend. GCS auth: Application Default Credentials — Workload
 * Identity on GKE, `gcloud auth application-default login` / service-account
 * JSON locally. When no credentials are resolvable at all, every function
 * degrades (returns false/null) and sessions are neither archived nor restored; after a
 * few such failures storage is off for a while (CREDS_RETRY_MS), so not every call pays a probe.
 *
 * Object layout:
 *   {bucket}/claw-sessions/{conversationId}/{relativePath}
 */

import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import {
  createStorageService,
  isPreconditionFailed,
  setStorageLogger,
  type StorageService,
} from "@xyne/storage";
import { GCS, STORAGE } from "./config.js";
import { indexPrefixFor } from "./debug/keys.js";
import { createLogger } from "./logger.js";
import { SEALED_SESSION_EXT } from "./sealed-session.js";
import { keptAfterClear } from "./session-cleared.js";
import { metric } from "./metrics.js";

const log = createLogger("gcs");

setStorageLogger({
  info: (msg, ...meta) => log.info(msg, ...meta),
  warn: (msg, ...meta) => log.warn(msg, ...meta),
  error: (msg, ...meta) => log.error(msg, ...meta),
});

const BUCKET = STORAGE.provider === "s3" ? STORAGE.s3BucketName : GCS.bucketName;
const SESSION_PREFIX = "claw-sessions";
// Per-run debugger snapshots live OUTSIDE the session prefix on purpose:
// gcsRestoreSessionToDisk pulls everything under claw-sessions/{id}/ back onto the
// PVC, and these snapshots are exactly the unbounded O(turns²) growth that
// filled a pod's disk (prod ENOSPC incident 2026-06-12). They are written
// straight to GCS after each run and read back only by the debug route.
const DEBUG_RUN_PREFIX = "claw-debug-runs";
// Terminal-result markers for run idempotency. Written by xyne-claw the moment
// a run produces its terminal result (BEFORE the result callback, which a
// deploy/SIGTERM can drop). The recovery worker + xyne-claw /run check this
// before (re-)executing, so an already-finished run is never re-run — the fix
// for the 2026-06-11 "completed sessions re-executed on restart" incident.
// Source of truth for "did this finish?", independent of the lossy callback.
const RESULT_MARKER_PREFIX = "claw-results";
// When a session was cleared. Outside the session prefix: a restore copies everything under it.
const CLEARED_PREFIX = "claw-cleared-sessions";

// Per-request write timeout. SIGTERM drain gives the pod ~30s; a hung upload
// must fail fast enough for its retry to still run within it.
const STORAGE_TIMEOUT_MS = 15_000;

export interface SessionArchiveObject {
  path: string;
  sizeBytes: number;
  updatedMs: number;
}

// Without usable credentials (local dev without ADC), stop trying for a while rather
// than pay the probe on every call. Not for good: a brief ADC failure at pod startup
// once turned direct storage off for the process's whole life. And only after
// CREDS_FAILURE_LIMIT failures, never once a session listing has worked: from then on
// a credentials error is a blip that fails its own call only.
let credentialsDisabledAt: number | null = null;
let credentialsFailures = 0;
let storageWorked = false;
const CREDS_FAILURE_LIMIT = 3;
const CREDS_RETRY_MS = Number(process.env["STORAGE_CREDS_RETRY_MS"] ?? 300_000);
let storage: StorageService | null = null;

/** Whether sessions are archived at all; also while storage is paused. */
export const hasSessionArchive = BUCKET.length > 0;

export function gcsDirectConfigured(): boolean {
  if (credentialsDisabledAt !== null && Date.now() - credentialsDisabledAt >= CREDS_RETRY_MS) {
    credentialsDisabledAt = null;
    credentialsFailures = 0;
    log.info("[gcs] credential cooldown elapsed — re-enabling direct storage probe");
  }
  return BUCKET.length > 0 && credentialsDisabledAt === null;
}

function getStorage(): StorageService | null {
  if (!gcsDirectConfigured()) return null;
  if (!storage) {
    storage = createStorageService(
      {
        provider: STORAGE.provider,
        gcs: {
          bucketName: GCS.bucketName,
          // apiEndpoint also flips the SDK into customEndpoint mode, which is
          // what lets the emulator work without any credentials at all.
          ...(GCS.fakeHost ? { apiEndpoint: GCS.fakeHost } : {}),
        },
        s3: {
          region: STORAGE.s3Region,
          bucketName: STORAGE.s3BucketName,
          ...(STORAGE.s3Endpoint ? { endpoint: STORAGE.s3Endpoint } : {}),
          ...(STORAGE.s3AccessKeyId
            ? { accessKeyId: STORAGE.s3AccessKeyId, secretAccessKey: STORAGE.s3SecretAccessKey }
            : {}),
        },
      },
      BUCKET,
    );
  }
  return storage;
}

/**
 * ADC resolution failures (no metadata server, no gcloud login, no key file)
 * on every call mean direct storage can't work in this process — disable it so
 * callers stop paying the probe cost and fail straight away.
 * Anything else (network blip, 5xx, IAM denial) stays retryable per call.
 */
function noteIfCredsError(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (/could not load the default credentials|unable to detect.*project|metadata|Could not load credentials/i.test(msg)) {
    if (storageWorked || ++credentialsFailures < CREDS_FAILURE_LIMIT) return;
    credentialsDisabledAt = Date.now();
    log.warn(`[gcs] no application default credentials — direct storage disabled for ${CREDS_RETRY_MS}ms: sessions are not archived or restored`);
  }
}

/** A listing came back, so the credentials work: ends a pause that began while it was under way. */
function noteStorageWorked(): void {
  storageWorked = true;
  credentialsDisabledAt = null;
}

function isMissingFile(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function objectName(conversationId: string, relPath: string): string {
  return `${SESSION_PREFIX}/${conversationId}/${relPath}`;
}

function sessionPrefix(conversationId: string): string {
  return `${SESSION_PREFIX}/${conversationId}/`;
}

// Cap concurrent uploads so the SIGTERM mass-flush (every active session at
// once) doesn't open an unbounded number of streams.
const UPLOAD_CONCURRENCY = 4;
// Above this, use GCS's resumable protocol (recommended cutoff ~8 MiB); below
// it the extra session-initiation round-trip isn't worth it. S3 ignores this.
const RESUMABLE_THRESHOLD_BYTES = 8 * 1024 * 1024;

export interface SessionDiskFile {
  /** Relative path inside the session dir (becomes the object suffix). */
  path: string;
  /** Absolute path on local disk to stream from. */
  absPath: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface GcsUploadSessionOptions {
  createOnly?: boolean;
}

/** Promise.all that waits for every one, also after a failure: nothing is still being written when it returns. */
async function allDone(work: Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(work)).find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) throw failed.reason;
}

/**
 * Stream every session file from DISK to storage. Returns true only on FULL
 * success. Streaming (vs. the old read-all-into-base64) means memory use is
 * O(concurrency × chunk), not O(session size) — huge sessions used to die in
 * collectSessionFiles with "Invalid string length" before upload even began.
 */
export async function gcsUploadSessionFromDisk(
  conversationId: string,
  files: SessionDiskFile[],
  options: GcsUploadSessionOptions = {},
): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    const queue = [...files];
    let failed = false;
    let vanished = 0;
    const worker = async (): Promise<void> => {
      for (let f = queue.shift(); f && !failed; f = queue.shift()) {
        const stream = createReadStream(f.absPath);
        // A read stream reports ENOENT via an async 'error' event, not via the
        // await below, so without this it escapes the try/catch and kills the
        // process. Racing it makes a vanished file an ordinary rejection.
        const streamFailure = new Promise<never>((_, reject) => {
          stream.once("error", reject);
        });
        void streamFailure.catch(() => {});
        try {
          await Promise.race([
            client.uploadStreamToPath(stream, {
              path: objectName(conversationId, f.path),
              contentType: "application/octet-stream",
              resumable: f.sizeBytes > RESUMABLE_THRESHOLD_BYTES,
              timeoutMs: STORAGE_TIMEOUT_MS,
              ...(options.createOnly ? { ifNotExists: true } : {}),
            }),
            streamFailure,
          ]);
        } catch (err) {
          // Tool-result spill files are written and cleaned concurrently, so one
          // can disappear mid-archive. That file is unrecoverable either way —
          // skipping keeps the rest of the session archivable.
          if (isMissingFile(err)) {
            stream.destroy();
            vanished += 1;
            log.warn(`[gcs] skipping vanished session file ${f.path} for ${conversationId}`);
            continue;
          }
          stream.destroy();
          failed = true; // stop the other workers draining the queue
          throw err;
        }
      }
    };
    await allDone(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, files.length) }, worker));
    if (vanished > 0) metric.count("session_archive_file_vanished", { count: vanished });
    return true;
  } catch (err) {
    if (options.createOnly && isPreconditionFailed(err)) {
      log.warn(`session_pvc_selfheal_lost_race conversationId=${conversationId}`);
      return true;
    }
    noteIfCredsError(err);
    log.warn(`[gcs] direct upload failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * Write one session file straight to the archive, at the same object path the
 * full archive would use. Spilled tool results are handed to the model as
 * absolute local paths, but the next turn of that session can be claimed by a
 * different pod, which restores the session from GCS and never sees a file
 * written after the last archive. Writing through here makes the restore carry
 * it, so the path the model was given still resolves.
 */
export async function gcsUploadSessionFile(
  conversationId: string,
  relPath: string,
  data: string | Buffer,
): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    await client.uploadFileV2(typeof data === "string" ? Buffer.from(data, "utf8") : data, {
      path: objectName(conversationId, relPath),
      contentType: "application/octet-stream",
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    noteIfCredsError(err);
    metric.count("session_file_writethrough_failed");
    log.warn(
      `[gcs] write-through failed for ${conversationId}/${relPath}:`,
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}

/** Upload one per-run debug snapshot. Returns true on success. */
export async function gcsUploadDebugRun(storeKey: string, fileName: string, data: Buffer): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    await client.uploadFileV2(data, {
      path: `${DEBUG_RUN_PREFIX}/${storeKey}/${fileName}`,
      contentType: "application/json",
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug-run upload failed for ${storeKey}/${fileName}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * Upload a debug run with bounded retries.
 *
 * A single-attempt upload meant one transient 5xx cost the run its only
 * off-pod artifact — and the PVC copy is exactly what gets evicted later, so
 * the trace disappeared entirely. Three attempts with backoff turns a blip
 * into a non-event; a real outage still degrades to PVC-only, which the
 * retrieval path handles.
 */
export async function gcsUploadDebugRunWithRetries(
  storeKey: string,
  fileName: string,
  data: Buffer,
  attempts = 3,
): Promise<boolean> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (await gcsUploadDebugRun(storeKey, fileName, data)) {
      if (attempt > 1) log.info(`[gcs] debug-run upload for ${storeKey}/${fileName} succeeded on attempt ${attempt}`);
      return true;
    }
    // A credential failure is not retryable within this window — bail early
    // rather than burning the backoff on a guaranteed miss.
    if (!gcsDirectConfigured()) return false;
    if (attempt < attempts) await new Promise((r) => setTimeout(r, 500 * 2 ** (attempt - 1)));
  }
  return false;
}

/**
 * Write a run-discovery marker.
 *
 * The storeKey a run was written under is not derivable from the conversation
 * id — branch keys, per-user twin keys and userId-prefixed agent-chat keys all
 * exist, and every reader that GUESSED the shape eventually 404'd a run that
 * was sitting right there. The marker encodes the real storeKey in its own
 * object name, so discovery becomes a list instead of a guess.
 */
const DEBUG_INDEX_BODY = Buffer.from("{}");

export async function gcsPutDebugIndex(indexRelPath: string): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    await client.uploadFileV2(DEBUG_INDEX_BODY, {
      path: `${DEBUG_RUN_PREFIX}/${indexRelPath}`,
      contentType: "application/json",
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug index write failed for ${indexRelPath}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * List discovery markers for a conversation. Returns relative names under the
 * debug-run prefix (i.e. `_index/<convId>/<runId>~<storeKey>.json`).
 *
 * null means "the listing FAILED" — the caller falls back to key guessing and
 * tells the user the read was degraded. Storage being switched off is not a
 * failure: a dev box with no bucket has no markers to find, and reporting that
 * as degraded made every local debug read look broken, so it returns [].
 */
export async function gcsListDebugIndex(convId: string): Promise<string[] | null> {
  const client = getStorage();
  if (!client) return [];
  const prefix = `${DEBUG_RUN_PREFIX}/${indexPrefixFor(convId)}`;
  try {
    const files = await client.listFiles(prefix);
    return files.map((f) => f.name.slice(`${DEBUG_RUN_PREFIX}/`.length)).filter(Boolean);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug index list failed for ${convId}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * Delete one storeKey's discovery markers for a conversation.
 *
 * `/clear` used to drop `claw-debug-runs/<storeKey>/*` and stop there, leaving
 * the markers pointing at objects that no longer exist — discovery then listed
 * phantom runs that 404'd on open. Markers are written under BOTH the raw
 * conversation id and the session key, so the caller passes each id it might
 * have been indexed under; the storeKey suffix in the marker NAME is what makes
 * the match exact, so a conversation's OTHER store keys are never touched.
 * Returns how many markers were removed.
 */
export async function gcsDeleteDebugIndex(convId: string, storeKey: string): Promise<number> {
  const client = getStorage();
  if (!client) return 0;
  const prefix = `${DEBUG_RUN_PREFIX}/${indexPrefixFor(convId)}`;
  const suffix = `~${storeKey}.json`;
  try {
    const files = await client.listFiles(prefix);
    let deleted = 0;
    for (const f of files) {
      if (!f.name.endsWith(suffix)) continue;
      try {
        await client.deleteFile(f.name);
        deleted++;
      } catch {
        // Best-effort: a stranded marker resolves to a missing run, which the
        // read path already tolerates.
      }
    }
    return deleted;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug index delete failed for ${convId}/${storeKey}:`, err instanceof Error ? err.message : String(err));
    return 0;
  }
}

/** Delete every debug object for a storeKey. Used when a session is cleared. */
export async function gcsDeleteDebugRuns(storeKey: string): Promise<number> {
  const client = getStorage();
  if (!client) return 0;
  const prefix = `${DEBUG_RUN_PREFIX}/${storeKey}/`;
  try {
    const files = await client.listFiles(prefix);
    let deleted = 0;
    for (const f of files) {
      try {
        await client.deleteFile(f.name);
        deleted++;
      } catch {
        // Best-effort: a leftover object costs storage, not correctness.
      }
    }
    return deleted;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug-run delete failed for ${storeKey}:`, err instanceof Error ? err.message : String(err));
    return 0;
  }
}

/** Download an arbitrary object under the debug-run prefix (index markers, packed runs). */
export async function gcsDownloadDebugObject(relPath: string): Promise<Buffer | null> {
  const client = getStorage();
  if (!client) return null;
  try {
    return await client.getFileBuffer(`${DEBUG_RUN_PREFIX}/${relPath}`);
  } catch {
    return null;
  }
}

/** Upload an arbitrary object under the debug-run prefix (packed v2 runs). */
export async function gcsUploadDebugObject(relPath: string, data: Buffer, contentType = "application/gzip"): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    await client.uploadFileV2(data, {
      path: `${DEBUG_RUN_PREFIX}/${relPath}`,
      contentType,
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug object upload failed for ${relPath}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * List per-run debug snapshot file names for a session (bare names, no prefix).
 *
 * Same null-vs-[] contract as gcsListDebugIndex: null is a real listing
 * failure (caller falls back to local files and reports a degraded read),
 * [] is "storage is not configured, so there is nothing off-pod to find".
 */
export async function gcsListDebugRuns(storeKey: string): Promise<string[] | null> {
  const client = getStorage();
  if (!client) return [];
  const prefix = `${DEBUG_RUN_PREFIX}/${storeKey}/`;
  try {
    const files = await client.listFiles(prefix);
    return files.map((f) => f.name.slice(prefix.length)).filter(Boolean);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug-run list failed for ${storeKey}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * Download an arbitrary object by its full name. Used to pull run attachments
 * that claw-auth parked in the store instead of base64-inlining them into the
 * /run body (`gcsRef`). Returns null on error/disabled so the caller can decide
 * whether the attachment is droppable.
 */
const ATTACHMENT_PREFIX = "claw-attachments";

function attachmentPrefix(conversationKey: string): string {
  return `${ATTACHMENT_PREFIX}/${conversationKey}/`;
}

export async function gcsUploadConversationAttachment(
  conversationKey: string,
  relPath: string,
  data: Buffer,
): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    await client.uploadFileV2(data, {
      path: `${attachmentPrefix(conversationKey)}${relPath}`,
      contentType: "application/octet-stream",
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] attachment upload failed for ${conversationKey}/${relPath}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

export async function gcsListConversationAttachments(
  conversationKey: string,
): Promise<Array<{ relPath: string; objectName: string; size: number }> | null> {
  const client = getStorage();
  if (!client) return [];
  const prefix = attachmentPrefix(conversationKey);
  try {
    const files = await client.listFiles(prefix);
    return files
      .map((f) => ({ relPath: f.name.slice(prefix.length), objectName: f.name, size: Number(f.size ?? 0) }))
      .filter((f) => f.relPath.length > 0);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] attachment listing failed for ${conversationKey}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function gcsDownloadObject(objectName: string): Promise<Buffer | null> {
  const client = getStorage();
  if (!client) return null;
  try {
    return await client.getFileBuffer(objectName);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] object download failed for ${objectName}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/** Download one per-run debug snapshot. Returns null on error/missing. */
export async function gcsDownloadDebugRun(storeKey: string, fileName: string): Promise<Buffer | null> {
  const client = getStorage();
  if (!client) return null;
  try {
    return await client.getFileBuffer(`${DEBUG_RUN_PREFIX}/${storeKey}/${fileName}`);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] debug-run download failed for ${storeKey}/${fileName}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/** Write a terminal-result marker for run idempotency. Returns true on success. */
export async function gcsUploadResultMarker(idempotencyKey: string, data: Buffer): Promise<boolean> {
  const client = getStorage();
  if (!client) return false;
  try {
    await client.uploadFileV2(data, {
      path: `${RESULT_MARKER_PREFIX}/${idempotencyKey}.json`,
      contentType: "application/json",
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
    return true;
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] result-marker upload failed for ${idempotencyKey}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
}

/** Read a terminal-result marker. Returns null on missing/error (treat as "not done"). */
export async function gcsDownloadResultMarker(idempotencyKey: string): Promise<Buffer | null> {
  const client = getStorage();
  if (!client) return null;
  const markerPath = `${RESULT_MARKER_PREFIX}/${idempotencyKey}.json`;
  try {
    // A missing marker is the common case (run not finished) — not an error,
    // so probe existence first instead of letting the read fail noisily.
    if (!(await client.fileExists(markerPath))) return null;
    return await client.getFileBuffer(markerPath);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] result-marker download failed for ${idempotencyKey}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * Newest `updated` timestamp (epoch ms) across a session's objects —
 * a cheap freshness probe (metadata-only list, no downloads) used by
 * ensureFreshSession() to decide whether the local PVC copy is stale
 * (last turn ran on another pod). Returns:
 *   - epoch ms of the newest object on success
 *   - 0 when storage is reachable and no archive exists
 *   - null on error/disabled — caller treats freshness as unknown
 * Files from before the session was cleared (`clearedAt`, as gcsSessionClearedAt gives it) don't count.
 */
export async function gcsSessionUpdatedAt(conversationId: string, clearedAt: Promise<number | null> = Promise.resolve(0)): Promise<number | null> {
  const client = getStorage();
  if (!client) return null;
  try {
    const files = await client.listFiles(sessionPrefix(conversationId));
    noteStorageWorked();
    const prefix = sessionPrefix(conversationId);
    const objects = files.map((f) => ({ path: f.name.slice(prefix.length), updatedMs: f.updated?.getTime() || 0 }));
    return Math.max(0, ...keptAfterClear(objects, (await clearedAt) ?? 0).map((f) => f.updatedMs));
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] freshness probe failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * List every archived session file directly from storage. Returns null on
 * error/disabled, [] when storage is reachable and no archive exists.
 */
export async function gcsListSessionObjects(conversationId: string): Promise<SessionArchiveObject[] | null> {
  const client = getStorage();
  if (!client) return null;
  const prefix = sessionPrefix(conversationId);
  try {
    const files = await client.listFiles(prefix);
    return files
      .map((f) => {
        const rel = f.name.slice(prefix.length);
        if (!rel) return null;
        return {
          path: rel,
          sizeBytes: Number.isFinite(f.size) ? (f.size as number) : 0,
          updatedMs: f.updated?.getTime() ?? 0,
        };
      })
      .filter((f): f is SessionArchiveObject => f !== null);
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] direct list failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * Delete a session's archive from storage: every object under
 * `claw-sessions/{id}/` but those of a session begun since `clearedAt`. Without this, deleting only the local session dir
 * (session-store `deleteSession`) leaves the GCS snapshot behind, so the next
 * message resumes the archived session from storage — which makes `/clear`
 * ineffective and lets a poisoned history (e.g. an unsupported image block that
 * 400s every provider) survive forever (prod 2026-08-24). Returns:
 *   - "deleted"   nothing of the archive is left
 *   - "disabled"  no storage is configured, so there is no archive
 *   - "failed"    some or all of it may still be there, or storage is paused
 */
export async function gcsDeleteSession(conversationId: string, clearedAt: Date): Promise<"deleted" | "disabled" | "failed"> {
  const client = getStorage();
  if (!client) return BUCKET ? "failed" : "disabled";
  const prefix = sessionPrefix(conversationId);
  try {
    const list = async () => (await client.listFiles(prefix)).filter((f) => f.name.slice(prefix.length));
    const found = await list();
    const since = new Set(
      keptAfterClear(
        found.map((f) => ({ path: f.name.slice(prefix.length), updatedMs: f.updated?.getTime() || 0, name: f.name })),
        clearedAt.getTime(),
      ).map((f) => f.name),
    );
    const targets = found.filter((f) => !since.has(f.name));
    const remove = async (files: typeof targets): Promise<number> => {
      if (files.length === 0) return 0;
      for (const f of files) {
        try {
          await client.deleteFile(f.name);
        } catch (err) {
          // Keep going so one stuck object doesn't strand the rest of the archive.
          log.warn(`[gcs] session object delete failed ${f.name}:`, err instanceof Error ? err.message : String(err));
        }
      }
      // Asked again: a delete can also end quietly without having deleted.
      // Only what was there before counts, not what a run has saved meanwhile.
      const was = new Map(files.map((f) => [f.name, f.updated?.getTime()]));
      return (await list()).filter((f) => was.has(f.name) && was.get(f.name) === f.updated?.getTime()).length;
    };
    // Transcripts last, once the rest is gone: they are what tells that the files beside them are from before the clear.
    const isTranscript = (f: (typeof targets)[number]) => f.name.endsWith(SEALED_SESSION_EXT);
    const left = (await remove(targets.filter((f) => !isTranscript(f)))) || (await remove(targets.filter(isTranscript)));
    log.info(`[gcs] Deleted session archive ${conversationId} (${targets.length} objects, ${left} left)`);
    return left === 0 ? "deleted" : "failed";
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] direct session-archive delete failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
    return "failed";
  }
}

/** Delete these files of a session's archive, as far as possible. */
export async function gcsDeleteSessionFiles(conversationId: string, paths: string[]): Promise<void> {
  const client = getStorage();
  if (!client) return;
  for (const file of paths) {
    await client.deleteFile(objectName(conversationId, file)).catch((err: unknown) => {
      log.warn(`[gcs] session object delete failed ${conversationId}/${file}:`, err instanceof Error ? err.message : String(err));
    });
  }
}

/** The marks of a session's clears, each named for its time: an object's own date can change later. */
const clearedPrefix = (conversationId: string): string => `${CLEARED_PREFIX}/${conversationId}/`;

/**
 * Record that a session was cleared at `at`: files from before it aren't used again. False when it could
 * not be; without storage there is nothing to mark.
 */
export async function gcsMarkSessionCleared(conversationId: string, at: Date): Promise<boolean> {
  const client = getStorage();
  if (!client) return !BUCKET;
  try {
    await client.uploadFileV2(Buffer.from("{}", "utf8"), {
      path: `${clearedPrefix(conversationId)}${at.toISOString()}`,
      contentType: "application/json",
      timeoutMs: STORAGE_TIMEOUT_MS,
    });
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] cleared-marker upload failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
    return false;
  }
  return true;
}

/** Delete the marks from before `at`, as far as possible: with the one of `at` they say nothing more. */
export async function gcsDeleteOlderMarks(conversationId: string, at: Date): Promise<void> {
  const client = getStorage();
  if (!client) return;
  const prefix = clearedPrefix(conversationId);
  try {
    for (const mark of await client.listFiles(prefix)) {
      if (Date.parse(mark.name.slice(prefix.length)) < at.getTime()) await client.deleteFile(mark.name);
    }
  } catch (err) {
    log.warn(`[gcs] older cleared-markers not deleted for ${conversationId}:`, err instanceof Error ? err.message : String(err));
  }
}

/**
 * When the session was last cleared (epoch ms), 0 when it never was, null when storage can't say:
 * it fails twice, or takes longer than STORAGE_TIMEOUT_MS in all.
 */
export async function gcsSessionClearedAt(conversationId: string): Promise<number | null> {
  const prefix = clearedPrefix(conversationId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), STORAGE_TIMEOUT_MS);
  });
  late.catch(() => {});
  try {
    for (let attempt = 1; ; attempt++) {
      const client = getStorage();
      if (!client) return BUCKET ? null : 0;
      try {
        const marks = await Promise.race([client.listFiles(prefix), late]);
        return marks.reduce((last, f) => Math.max(last, Date.parse(f.name.slice(prefix.length)) || 0), 0);
      } catch (err) {
        // Not counted by noteIfCredsError: the session listing it goes with counts the same failure.
        log.warn(`[gcs] cleared-marker lookup failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
        if (attempt === 2) return null;
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Move a finished download to `destDir`, over what is there; with `keepExisting`, only where nothing
 * is: a rename onto a directory with files in it fails, so there is no gap between check and move.
 */
export async function putInPlace(tmpDir: string, destDir: string, keepExisting = false): Promise<void> {
  if (!keepExisting) await rm(destDir, { recursive: true, force: true }).catch(() => {});
  try {
    await rename(tmpDir, destDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!keepExisting || (code !== "ENOTEMPTY" && code !== "EEXIST")) throw err;
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * List + stream every session file directly from storage into `destDir`. Returns:
 *   - "restored" when at least one file was downloaded and size-verified
 *   - "missing" when storage is reachable and holds no archive, or only what was cleared since
 *   - null on error/disabled — the caller fails the restore
 * With `keepExisting`, a `destDir` that appeared while this was downloading stays as it is.
 */
export async function gcsRestoreSessionToDisk(
  conversationId: string,
  destDir: string,
  options: { keepExisting?: boolean } = {},
): Promise<"restored" | "missing" | null> {
  const client = getStorage();
  if (!client) return null;
  const prefix = sessionPrefix(conversationId);
  try {
    const files = await client.listFiles(prefix);
    noteStorageWorked();
    const archived = files
      .map((f) => ({ name: f.name, size: f.size, path: f.name.slice(prefix.length), updatedMs: f.updated?.getTime() || 0 }))
      .filter((f) => f.path && !f.path.includes("..") && !f.path.startsWith("/"));
    if (archived.length === 0) return "missing";
    const clearTime = async () => {
      const at = await gcsSessionClearedAt(conversationId);
      if (at === null) throw new Error("can't tell whether the session was cleared");
      return at;
    };
    const sessionFiles = keptAfterClear(archived, await clearTime());
    if (sessionFiles.length === 0) return "missing";

    const tmpDir = `${destDir}.restore-${randomUUID().slice(0, 8)}`;
    await mkdir(tmpDir, { recursive: true });
    try {
      const queue = [...sessionFiles];
      let failed = false;
      const download = async (): Promise<void> => {
        for (let f = queue.shift(); f && !failed; f = queue.shift()) {
          const dest = path.join(tmpDir, f.path);
          await mkdir(path.dirname(dest), { recursive: true });
          await pipeline(await client.createReadStream(f.name), createWriteStream(dest));
          const actual = (await stat(dest)).size;
          const expected = Number.isFinite(f.size) ? (f.size as number) : actual;
          if (actual !== expected) {
            throw new Error(`size mismatch for ${f.path}: expected ${expected}, got ${actual}`);
          }
        }
      };
      await allDone(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, sessionFiles.length) }, () => download().catch((err: unknown) => {
        failed = true;
        throw err;
      })));
      // Asked again, for a clear that came while this was downloading.
      const kept = new Set(keptAfterClear(sessionFiles, await clearTime()));
      if (kept.size === 0) {
        await rm(tmpDir, { recursive: true, force: true });
        return "missing";
      }
      for (const f of sessionFiles) if (!kept.has(f)) await rm(path.join(tmpDir, f.path), { force: true });
      await putInPlace(tmpDir, destDir, options.keepExisting);
      return "restored";
    } catch (err) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  } catch (err) {
    noteIfCredsError(err);
    log.warn(`[gcs] direct restore failed for ${conversationId}:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}
