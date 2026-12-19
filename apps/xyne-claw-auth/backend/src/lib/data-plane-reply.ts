/**
 * The reply's text as the data plane streams it to claw-auth (POST /data-plane/stream,
 * routes/run.ts): forwarded to the run's progress target, and the parts a stopped reply
 * never finished kept for its stored answer.
 */
import { z } from "zod";
import { redisService } from "../redis.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { internalFetch } from "./safe-fetch.js";
import { runCallbackHeaders } from "./internal-service-auth.js";
import { dataPlaneRunFor, fromJson, type ProgressTarget } from "./data-plane.js";

const log = createLogger("data-plane");

const STREAMING_TTL_SECONDS = 60;
const UNFINISHED_TTL_SECONDS = 15 * 60;
const UNFINISHED_WAIT_MS = 3_000;
const MAX_UNFINISHED_CHARS = 1_000_000;
const streamingKey = (runId: string) => `claw-dp:streaming:${runId}`;
const unfinishedKey = (runId: string) => `claw-dp:unfinished:${runId}`;

/** One piece of the reply as the data plane streams it: text or thinking, by pi's part id. */
export const ReplyDelta = z.object({ kind: z.enum(["text", "reasoning"]), partId: z.string(), text: z.string() });
export type ReplyDelta = z.infer<typeof ReplyDelta>;
const ReplyDeltas = z.array(ReplyDelta);

/** The run's reply is streaming: a stopped result waits for its end (see takeUnfinished). */
export async function markReplyStreaming(runId: string): Promise<void> {
  await redisService.getConnection().setex(streamingKey(runId), STREAMING_TTL_SECONDS, "1");
}

/** A reply's stream ended; keep the parts it never finished (the data plane streamed them but never sealed them) for the run's stored answer. */
export async function endReplyStream(runId: string, unfinished: ReplyDelta[]): Promise<void> {
  const redis = redisService.getConnection();
  if (unfinished.length > 0) {
    const kept = fromJson(ReplyDeltas, await redis.get(unfinishedKey(runId))) ?? [];
    let room = MAX_UNFINISHED_CHARS - kept.reduce((n, p) => n + p.text.length, 0);
    for (const p of unfinished) {
      if (room <= 0) break;
      kept.push({ ...p, text: p.text.slice(0, room) });
      room -= p.text.length;
    }
    await redis.setex(unfinishedKey(runId), UNFINISHED_TTL_SECONDS, JSON.stringify(kept));
  }
  await redis.del(streamingKey(runId));
}

/**
 * The parts the session's run streamed but never finished (a stopped or broken reply), once
 * its stream has ended: the data plane's last post can land just after the runtime's result,
 * so this waits for it a moment. Taken once.
 */
export async function takeUnfinished(sessionId: string): Promise<ReplyDelta[]> {
  const runId = await dataPlaneRunFor(sessionId).catch(() => null);
  if (!runId) return [];
  const redis = redisService.getConnection();
  for (let waited = 0; waited < UNFINISHED_WAIT_MS && (await redis.get(streamingKey(runId))); waited += 100) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const raw = await redis.get(unfinishedKey(runId));
  if (!raw) return [];
  await redis.del(unfinishedKey(runId));
  return fromJson(ReplyDeltas, raw) ?? [];
}

const PROGRESS_TIMEOUT_MS = 15_000;

/**
 * Post the deltas to the run's progress target in order, in the shape the runtime used to
 * send (`textDelta` / `reasoningDelta` with `partId`). Returns false when a POST failed.
 */
export async function forwardReplyDeltas(target: ProgressTarget & { userId?: string }, sessionId: string, deltas: ReplyDelta[]): Promise<boolean> {
  // The progress routes take the run's own token (requireResultToken), so a run with no user
  // stored can't be relayed.
  if (!target.userId) {
    log.warn(`[data-plane] reply deltas not relayed: no user stored for session=${sessionId}`);
    return false;
  }
  const headers = runCallbackHeaders({ sessionId, userId: target.userId, agentSlug: target.agentSlug ?? null }, target.url);
  let ok = true;
  for (const d of deltas) {
    try {
      // Only to a configured internal origin: the target comes from the run's request.
      const res = await internalFetch(
        target.url,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ sessionId, [d.kind === "text" ? "textDelta" : "reasoningDelta"]: d.text, partId: d.partId }),
        },
        { timeoutMs: PROGRESS_TIMEOUT_MS },
      );
      if (!res.ok) ok = false;
    } catch (err) {
      ok = false;
      log.warn(`[data-plane] reply delta POST failed session=${sessionId}: ${errMsg(err)}`);
    }
  }
  return ok;
}
