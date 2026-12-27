/**
 * Thin HTTP client for claw's /internal/user-memory/distill endpoint.
 *
 * Why on claw: LITELLM_API_KEY lives on claw. Same "LLM-on-claw-only"
 * invariant as the session curator (sessionCurator.ts).
 *
 * Returns [] on any failure (claw down, S2S mismatch, timeout, bad JSON,
 * etc). The caller handles the empty result — never crashes the pipeline.
 *
 * This module also persists the returned candidates into
 * `user_memory_candidates` with sourceRefs resolved from the input batch.
 */

import { Agent } from "undici";
import { errMsg } from "../lib/errors.js";
import { DIGITAL_TWIN_BANK_ID, getMemoryProvider } from "xyne-claw-shared";
import { baseRecordId, packRecordsIntoBatches } from "./userMemoryBatcher.js";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger, createTraceId } from "../logger.js";
import type {
  ExistingUserMemory,
  UserMemoryCandidatePayload,
  UserMemoryCuratorTrace,
  UserMemoryDistillRequest,
  UserMemoryDistillResponse,
  UserMemoryRecord,
} from "xyne-claw-shared";
import {
  startCuratorBatchEvent,
  updateCuratorBatchAttempt,
  finishCuratorBatchEvent,
  type PipelineEventStatus,
  type PipelineRecordPreview,
} from "./digitalTwinPipelineEvents.js";
import { autoApproves } from "./twinMemoryApproval.js";
import { ensureTwinBank, retainTwinMemory, subsystemOfTags } from "./twinMemoryBank.js";
import { runtimeAuthHeaders, serviceCallsConfigured } from "../lib/internal-call.js";
import { usageHeaders } from "../lib/http.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { TWIN_SEALING_FAILED } from "../lib/twin-event-error.js";
import { sealTwinTexts } from "../lib/twin-texts.js";

const logger = createLogger("user-memory-curator-client", createTraceId());
// claw's /distill runs its OWN retry ladder internally: up to
// USER_MEMORY_CURATOR_MAX_ATTEMPTS LLM calls, each timeout escalating by
// USER_MEMORY_CURATOR_TIMEOUT_STEP_MS (10m → 12m → 14m). This client fetch wraps
// that whole ladder in ONE request, so it must outlast the SUM of those
// per-attempt timeouts — otherwise it aborts a still-working curator before its
// later (longer) retries can finish. Compute from the same knobs (keep them in
// sync across both services) + a buffer for network/gateway overhead.
const CURATOR_BASE_MS = Number(process.env["USER_MEMORY_CURATOR_TIMEOUT_MS"] ?? 600_000);
const CURATOR_STEP_MS = Number(process.env["USER_MEMORY_CURATOR_TIMEOUT_STEP_MS"] ?? 120_000);
const CURATOR_ATTEMPTS = Math.max(1, Number(process.env["USER_MEMORY_CURATOR_MAX_ATTEMPTS"] ?? 3));
// Σ per-attempt timeouts = attempts·base + step·(0+1+…+(attempts−1)); +15% buffer.
const DISTILL_TIMEOUT_MS = Number(
  process.env["USER_MEMORY_CLIENT_TIMEOUT_MS"] ??
    Math.round(
      (CURATOR_ATTEMPTS * CURATOR_BASE_MS +
        CURATOR_STEP_MS * ((CURATOR_ATTEMPTS * (CURATOR_ATTEMPTS - 1)) / 2)) *
        1.15,
    ),
);

// The distill call is NON-streaming: claw sends response headers only AFTER the
// full LLM distill finishes (10–14 min). undici's default headersTimeout AND
// bodyTimeout are 300s (5 min), so the fetch would abort at ~5 min via a
// "Headers Timeout Error" REGARDLESS of the AbortSignal above — this is the real
// "5-minute timeout" we kept hitting. Disable both (0) so the AbortSignal is the
// sole clock; keep connectTimeout so a genuinely dead pod still fails fast.
const distillDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 10_000 });
const memory = getMemoryProvider();
export const DEFAULT_AUTO_APPROVE_MIN_SCORE = 0.9;

type SourceRef = Pick<UserMemoryRecord, "type" | "id" | "channelId" | "ts">;

/** Client-side attempts for the claw distill S2S call. The curator LLM already
 *  retries internally (no-tool-call / bad-json / 5xx); THIS layer covers
 *  TRANSPORT failures — claw restart, a connection dropped by an intermediate
 *  idle-timeout on a long call, or a 5xx — which otherwise silently lose the
 *  whole batch (trace=null, 0 candidates), exactly the "24 → 0, no trace" case. */
const DISTILL_CLIENT_ATTEMPTS = Math.max(1, Number(process.env["USER_MEMORY_CLIENT_MAX_ATTEMPTS"] ?? 3));

/** What every failed/refused distill call returns: no candidates, no trace. */
const noResult = () => ({ candidates: [], trace: null });
/** Linear backoff between transport retries. */
const backoff = (attempt: number) => new Promise((r) => setTimeout(r, 2000 * attempt));

async function distillUserMemoryViaClaw(
  req: UserMemoryDistillRequest,
  /** Fired at the START of each attempt so callers can surface live "running /
   *  retrying attempt N/M" state. `prevError` is set from attempt 2 onward. */
  onAttempt?: (attempt: number, maxAttempts: number, prevError?: string) => void,
): Promise<{ candidates: UserMemoryCandidatePayload[]; trace: UserMemoryCuratorTrace | null }> {
  if (!serviceCallsConfigured()) {
    logger.warn("[user-memory-curator-client] CLAW_SERVICE_PRIVATE_KEY not set — refusing call");
    return noResult();
  }
  const url = `${CONFIG.xyneClawUrl.replace(/\/$/, "")}/internal/user-memory/distill`;

  let prevError: string | undefined;
  for (let attempt = 1; attempt <= DISTILL_CLIENT_ATTEMPTS; attempt++) {
    onAttempt?.(attempt, DISTILL_CLIENT_ATTEMPTS, prevError);
    const tStart = Date.now();
    try {
      const res = await internalFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...runtimeAuthHeaders("POST", url),
          ...usageHeaders({ userId: req.userId }),
        },
        body: JSON.stringify({ ...req, includeTrace: true }),
        signal: AbortSignal.timeout(DISTILL_TIMEOUT_MS),
        // `dispatcher` is an undici extension not in the DOM RequestInit type.
        dispatcher: distillDispatcher,
      } as unknown as RequestInit);
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        logger.warn("[user-memory-curator-client] non-OK from claw", {
          status: res.status,
          body: body.slice(0, 300),
          userId: req.userId,
          recordsCount: req.records.length,
          durationMs: Date.now() - tStart,
          attempt,
          maxAttempts: DISTILL_CLIENT_ATTEMPTS,
        });
        // 5xx/gateway = transient → retry; 4xx is a real request problem → don't.
        if (res.status >= 500 && attempt < DISTILL_CLIENT_ATTEMPTS) {
          prevError = `claw ${res.status}`;
          await backoff(attempt);
          continue;
        }
        return noResult();
      }
      const data = (await res.json()) as UserMemoryDistillResponse;
      if (!data.success || !Array.isArray(data.candidates)) {
        // claw responded (not a transport failure) — malformed body; don't retry.
        logger.warn("[user-memory-curator-client] malformed response", {
          error: data.error,
          userId: req.userId,
          recordsCount: req.records.length,
        });
        return noResult();
      }
      if (attempt > 1) {
        logger.info("[user-memory-curator-client] distill succeeded on retry", { userId: req.userId, attempt });
      }
      return { candidates: data.candidates, trace: data.trace ?? null };
    } catch (err) {
      // Transport failure: timeout / connection reset / dropped by an
      // intermediate proxy on a long call — the failure that was losing whole
      // batches. Retry with backoff; only give up after the last attempt.
      const isLast = attempt >= DISTILL_CLIENT_ATTEMPTS;
      logger.error("[user-memory-curator-client] call failed", {
        err: errMsg(err),
        name: err instanceof Error ? err.name : "unknown",
        cause:
          err instanceof Error && (err as { cause?: unknown }).cause
            ? String((err as { cause?: unknown }).cause)
            : undefined,
        url,
        userId: req.userId,
        recordsCount: req.records.length,
        durationMs: Date.now() - tStart,
        timeoutMs: DISTILL_TIMEOUT_MS,
        attempt,
        maxAttempts: DISTILL_CLIENT_ATTEMPTS,
        willRetry: !isLast,
      });
      if (!isLast) {
        prevError = errMsg(err);
        await backoff(attempt);
        continue;
      }
      return noResult();
    }
  }
  return noResult();
}

/** How many of the user's existing memories to pull for update-vs-create
 *  reconciliation. Note: the twin bank is shared across all opted-in users and
 *  Hindsight's list endpoint can't tag-filter server-side, so listMemories
 *  fetches a wide page then filters to `user:<id>` client-side. 200 comfortably
 *  covers a single user at today's opt-in scale; if the shared bank grows large
 *  enough that a user's memories fall outside the first page, switch this to a
 *  tag-scoped recall() (server-side filtered) keyed off the batch gist. */
const MAX_EXISTING_MEMORIES = 200;

/**
 * Pull this user's already-approved memories from the twin bank so the curator
 * can update an existing fact instead of emitting a near-duplicate. Best-effort:
 * on any provider error we return [] and the curator simply creates as before.
 */
async function fetchExistingUserMemories(userId: string): Promise<ExistingUserMemory[]> {
  try {
    const page = await memory.listMemories(DIGITAL_TWIN_BANK_ID, {
      tags: [`user:${userId}`],
      limit: MAX_EXISTING_MEMORIES,
    });
    const out: ExistingUserMemory[] = [];
    for (const m of page.memories) {
      if (!m.id) continue;
      const subsystem = subsystemOfTags(m.tags);
      if (!subsystem) continue;  // no subsystem tag → can't reconcile safely
      out.push({ id: m.id, subsystem, text: m.content ?? "" });
    }
    return out;
  } catch (err) {
    logger.warn("[user-memory-curator-client] fetchExistingUserMemories failed — curator will create-only", {
      userId,
      err: errMsg(err),
    });
    return [];
  }
}

/** First 300 chars of each fed record, for the pipeline-event preview. */
function recordPreviews(records: UserMemoryRecord[]): PipelineRecordPreview[] {
  return records.map((r) => ({
    id: r.id,
    type: r.type,
    ts: r.ts,
    ...(r.channelId ? { channelId: r.channelId } : {}),
    ...(r.channelName ? { channelName: r.channelName } : {}),
    ...(r.title ? { title: r.title } : {}),
    textPreview: (r.text ?? "").slice(0, 300),
  }));
}

/**
 * High-level: take a record batch, run it through the curator, persist
 * candidates with resolved sourceRefs. Used by both the backfill worker (per
 * month-window) and the daily worker (per day).
 *
 * Returns the inserted candidate count for logging/progress UI.
 */
export async function curateAndPersistBatch(args: {
  userId: string;
  window: { from: Date; to: Date };
  records: UserMemoryRecord[];
  /** "backfill:<jobId>:<source>:<YYYY-MM>" or "daily:<YYYY-MM-DD>:<source>" or "upload:<filename>" */
  source: string;
}): Promise<number> {
  const { userId, window, records, source } = args;
  if (records.length === 0) return 0;

  const tStart = Date.now();
  const previews = recordPreviews(records);
  // "running" event BEFORE the slow distill call so the pipeline feed shows the
  // batch immediately (reload-survivably) instead of going silent for minutes.
  // Its id is reused to stamp candidates AND to write the terminal event below
  // (single row, no double-write).
  const eventId = await startCuratorBatchEvent({
    userId,
    source,
    window,
    recordCount: records.length,
    records: previews,
    maxAttempts: DISTILL_CLIENT_ATTEMPTS,
  });
  const existingMemories = await fetchExistingUserMemories(userId);

  const { candidates, trace } = await distillUserMemoryViaClaw(
    {
      userId,
      window: { from: window.from.toISOString(), to: window.to.toISOString() },
      records,
      existingMemories,
    },
    // Surface each distill attempt/retry on the running event.
    (attempt, maxAttempts, prevError) => {
      void updateCuratorBatchAttempt(eventId, attempt, maxAttempts, prevError);
    },
  );

  const emittedCount = trace?.emitted.length ?? 0;
  const keptCount = trace?.emitted.filter((e) => e.verdict === "kept").length ?? 0;
  const finish = (status: PipelineEventStatus, candidatesCreated: number, error: string | null = null) =>
    finishCuratorBatchEvent(eventId, {
      userId,
      source,
      window,
      status,
      recordCount: records.length,
      records: previews,
      existingMemoryCount: existingMemories.length,
      emittedCount,
      keptCount,
      candidatesCreated,
      autoApproved: 0,
      durationMs: Date.now() - tStart,
      error,
      trace,
    });

  if (candidates.length === 0) {
    await finish(trace?.error ? "error" : "empty", 0, trace?.error ?? null);
    return 0;
  }

  // Resolve groundedOnIds → sourceRefs using the input batch we sent. Records
  // may carry a `#pN` sub-chunk id (a batching artefact, see userMemoryBatcher);
  // strip it back to the real record id and dedupe so two sub-chunks of the same
  // unit don't produce duplicate sourceRefs.
  const byId = new Map(records.map((r) => [r.id, r]));
  const candidateRows = candidates.map((c) => {
    const refs: SourceRef[] = [];
    const seenIds = new Set<string>();
    for (const id of c.groundedOnIds) {
      const r = byId.get(id);
      if (!r) continue;
      const baseId = baseRecordId(r.id);
      if (seenIds.has(baseId)) continue;
      seenIds.add(baseId);
      refs.push({
        type: r.type,
        id: baseId,
        ...(r.channelId ? { channelId: r.channelId } : {}),
        ts: r.ts,
      });
    }
    return {
      userId,
      subsystem: c.subsystem,
      text: c.text,
      sourceRefs: refs,
      signalScore: c.signalScore,
      source,
    };
  });

  // Skip if for some reason every candidate lost its grounding mid-flight.
  const writable = candidateRows.filter((r) => r.sourceRefs.length > 0);
  if (writable.length === 0) {
    await finish("empty", 0);
    return 0;
  }

  // Sealed before anything is recorded or retained: a row is never written with its text.
  let markers: string[];
  try {
    markers = await sealTwinTexts(writable.map((r) => r.text));
  } catch (err) {
    await finish("error", 0, TWIN_SEALING_FAILED);
    throw err;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      digitalTwinMemoryApprovalMode: true,
      digitalTwinMemoryAutoApproveMinScore: true,
    },
  });
  const autoApproveEnabled = autoApproves(user);
  const minScore =
    user?.digitalTwinMemoryAutoApproveMinScore ??
    DEFAULT_AUTO_APPROVE_MIN_SCORE;
  const now = new Date();

  // Record the pipeline event FIRST — its id (a) is stamped onto every
  // candidate row and (b) is added as a `pipeline:<id>` TAG on any memory we
  // auto-retain. The tag is how the memories list finds the trace: Hindsight's
  // retain returns no usable id, so candidate.hindsightMemoryId is unreliable —
  // the tag travels with the memory and is returned by listMemories.
  // `writable.length` is the create count: createMany below inserts every row.
  const pipelineEventId = await finish("ok", writable.length);

  let autoApproved = 0;
  const rows: Array<Record<string, unknown>> = [];

  // Make sure the twin bank has observations enabled before we retain (cached).
  if (autoApproveEnabled) await ensureTwinBank();

  // R8: when claw's classifier scored a candidate, auto-approve needs BOTH the
  // curator's own score and the classifier's usefulness score.
  const jevScoreByText = new Map(
    candidates.filter((c) => typeof c.jevScore === "number").map((c) => [c.text, c.jevScore as number]),
  );
  // Auto-approve also needs a cited line the user wrote; the rest wait for them.
  const notOwnWords = new Set(candidates.filter((c) => c.ownWords !== true).map((c) => c.text));
  for (const [i, row] of writable.entries()) {
    const sealedRow = { ...row, text: markers[i]! };
    const jevScore = jevScoreByText.get(row.text as string);
    if (autoApproveEnabled && !notOwnWords.has(row.text) && row.signalScore >= minScore && (jevScore === undefined || jevScore >= 0.5)) {
      try {
        const hindsightMemoryId = await retainTwinMemory({
          userId,
          subsystem: row.subsystem,
          content: row.text,
          sourceRefs: row.sourceRefs,
          pipelineEventId,
        });
        rows.push({
          ...sealedRow,
          status: "approved",
          approvedAt: now,
          hindsightMemoryId,
          pipelineEventId,
        });
        autoApproved += 1;
        continue;
      } catch (err) {
        // Fail closed: if provider retention fails, keep the candidate in the
        // normal human review queue rather than dropping it or marking it
        // approved without a durable Hindsight memory.
        logger.warn(
          "[user-memory-curator-client] auto-approval retain failed; keeping pending",
          {
            userId,
            source,
            subsystem: row.subsystem,
            signalScore: row.signalScore,
            err: errMsg(err),
          },
        );
      }
    }

    rows.push({ ...sealedRow, status: "pending", pipelineEventId });
  }

  const result = await (prisma.userMemoryCandidate.createMany as any)({ data: rows });

  // The event was recorded before the retain loop (so its id could tag the
  // auto-approved memories); patch the real auto-approved count back now.
  if (pipelineEventId && autoApproved > 0) {
    await prisma.digitalTwinPipelineEvent.update({
      where: { id: pipelineEventId },
      data: { autoApproved },
    }).catch(() => {});
  }

  logger.info("[user-memory-curator-client] candidates persisted", {
    userId,
    source,
    received: candidates.length,
    inserted: result.count,
    autoApproved,
    approvalMode: user?.digitalTwinMemoryApprovalMode ?? "manual",
    minScore,
    pipelineEventId,
  });

  return result.count;
}

/**
 * Token-budgeted batching (userMemoryBatcher) + curateAndPersistBatch per batch.
 * Returns the summed inserted count. A batch error is rethrown unless
 * `onBatchError` is given, in which case it is handed there and the remaining
 * batches still run (the daily cron isolates failures this way).
 */
export async function curateRecordsInBatches(
  args: Parameters<typeof curateAndPersistBatch>[0],
  onBatchError?: (err: unknown) => void,
): Promise<number> {
  let total = 0;
  for (const batch of packRecordsIntoBatches(args.records)) {
    try {
      total += await curateAndPersistBatch({ ...args, records: batch });
    } catch (err) {
      if (!onBatchError) throw err;
      onBatchError(err);
    }
  }
  return total;
}
