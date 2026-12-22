/**
 * The per-conversation session lock, taken by xyne-claw around a run (its session-lock.ts).
 *
 * A run takes, extends and frees the lock of its own session only (ownSession), by its token. The
 * session files themselves never pass through here: the runtime keeps them in object storage
 * directly (its storage.ts).
 */

import { Router } from "express";
import type { Request, Response } from "express";
import { redisService } from "../redis.js";
import { guard } from "../acl/guard.js";
import { ownSession } from "../acl/policies/runtime.js";
import { requireAgentRun } from "../middleware/require-auth.js";

import { createLogger } from "../logger.js";
const log = createLogger("session-locks");

// ── Distributed per-conversation lock (HA) ───────────────────────────────────
// Ensures only one xyne-claw pod runs a given conversation's session at a time,
// so two pods can't restore the same session from GCS and corrupt the JSONL.
// Holder-token scoped so only the owner can release/refresh; TTL-bounded so a dead
// pod's lock frees up.
const LOCK_PREFIX = "claw-session-lock:";
const LOCK_TTL_MAX_MS = 30 * 60 * 1000; // clamp caller-supplied TTLs

function lockKey(conversationId: string): string {
  return `${LOCK_PREFIX}${conversationId}`;
}

/**
 * Allow only conversation IDs that look like ULIDs / UUIDs / similar.
 * Keep this aligned with xyne-claw's isSafeId: store keys append the agent
 * slug to a valid conversation id and may therefore exceed 100 characters.
 * The runtime accepts these filesystem/GCS-safe identifiers through 128.
 */
export function isSafeConversationId(id: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(id);
}

export const sessionLocksRouter = Router();

/**
 * GET /lock/:conversationId
 * Whether a session is locked, for migration/backfill tooling, which has no run: the runtime service.
 */
sessionLocksRouter.get("/lock/:conversationId", guard({ who: ["service:xyne-claw"] }), async (req: Request<{ conversationId: string }>, res: Response) => {
  const { conversationId } = req.params;
  if (!isSafeConversationId(conversationId)) {
    res.status(400).json({ success: false, error: "conversationId required" });
    return;
  }
  try {
    const redis = redisService.getConnection();
    const holder = await redis.get(lockKey(conversationId));
    res.json({ success: true, locked: !!holder });
  } catch (err) {
    log.warn(`[session-locks] lock status error for ${conversationId}:`, err instanceof Error ? err.message : err);
    res.status(503).json({ success: false, error: "lock status unavailable" });
  }
});

/**
 * POST /lock/:conversationId  body { holder, ttlMs }
 * Acquire the conversation lock. Returns { success, acquired }. `acquired` is
 * false when another holder already owns it. SET NX PX = atomic acquire+expire.
 */
sessionLocksRouter.post("/lock/:conversationId", requireAgentRun, guard({ who: ["run"], params: { conversationId: ownSession } }), async (req: Request<{ conversationId: string }>, res: Response) => {
  const { conversationId } = req.params;
  const { holder, ttlMs } = (req.body ?? {}) as { holder?: string; ttlMs?: number };
  if (!isSafeConversationId(conversationId) || !holder) {
    res.status(400).json({ success: false, error: "conversationId and holder required" });
    return;
  }
  const ttl = Math.min(Math.max(Number(ttlMs) || 0, 1000), LOCK_TTL_MAX_MS);
  try {
    const redis = redisService.getConnection();
    const ok = await redis.set(lockKey(conversationId), holder, "PX", ttl, "NX");
    res.json({ success: true, acquired: ok === "OK" });
  } catch (err) {
    // Fail-open: if Redis is unreachable, don't block runs — report acquired so
    // claw proceeds. The lock is an anti-corruption optimization, not a gate
    // that should take the whole fleet down during a Redis blip.
    log.warn(`[session-locks] lock acquire error for ${conversationId}:`, err instanceof Error ? err.message : err);
    res.json({ success: true, acquired: true, degraded: true });
  }
});

/**
 * POST /lock/:conversationId/refresh  body { holder, ttlMs }
 * Extend the TTL, but only if the caller still owns the lock.
 */
sessionLocksRouter.post("/lock/:conversationId/refresh", requireAgentRun, guard({ who: ["run"], params: { conversationId: ownSession } }), async (req: Request<{ conversationId: string }>, res: Response) => {
  const { conversationId } = req.params;
  const { holder, ttlMs } = (req.body ?? {}) as { holder?: string; ttlMs?: number };
  if (!isSafeConversationId(conversationId) || !holder) {
    res.status(400).json({ success: false, error: "conversationId and holder required" });
    return;
  }
  const ttl = Math.min(Math.max(Number(ttlMs) || 0, 1000), LOCK_TTL_MAX_MS);
  try {
    const redis = redisService.getConnection();
    // Refresh only if we're still the owner — defends against extending a lock
    // that already expired and was re-acquired by another pod.
    const refreshed = await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
      1,
      lockKey(conversationId),
      holder,
      String(ttl),
    );
    res.json({ success: true, refreshed: refreshed === 1 });
  } catch (err) {
    log.warn(`[session-locks] lock refresh error for ${conversationId}:`, err instanceof Error ? err.message : err);
    res.json({ success: true, refreshed: false, degraded: true });
  }
});

/**
 * DELETE /lock/:conversationId  body { holder }
 * Release the lock, but only if the caller owns it (compare-and-delete).
 */
sessionLocksRouter.delete("/lock/:conversationId", requireAgentRun, guard({ who: ["run"], params: { conversationId: ownSession } }), async (req: Request<{ conversationId: string }>, res: Response) => {
  const { conversationId } = req.params;
  const { holder } = (req.body ?? {}) as { holder?: string };
  if (!isSafeConversationId(conversationId) || !holder) {
    res.status(400).json({ success: false, error: "conversationId and holder required" });
    return;
  }
  try {
    const redis = redisService.getConnection();
    const released = await redis.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      1,
      lockKey(conversationId),
      holder,
    );
    res.json({ success: true, released: released === 1 });
  } catch (err) {
    log.warn(`[session-locks] lock release error for ${conversationId}:`, err instanceof Error ? err.message : err);
    res.json({ success: true, released: false, degraded: true });
  }
});
