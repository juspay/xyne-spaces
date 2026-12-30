/**
 * Mid-run message queue for Spaces agent conversations.
 *
 * Problem this solves
 * -------------------
 * xyne-claw holds a per-conversation session lock (xyne-claw/src/session-lock.ts,
 * keyed by conversationId) for the duration of an agent run. If a user sends a
 * second message while the agent is still processing the first, the second
 * /internal/run hits `SessionLockedError` inside the runtime and is silently
 * dropped (run.ts logs + returns with no callback) — the user gets nothing.
 *
 * This module lets claw-auth (which owns Redis; the runtime pod does not) put a
 * per-conversation "busy" marker down at dispatch time and, when busy, FIFO-queue
 * the incoming message + reply "queued". When the active run finishes, the
 * /webhook/result handler drains the next queued message and re-dispatches it.
 *
 * Ownership boundary
 * ------------------
 * All state lives in Redis under `claw:*` and `sealed:claw:*` keys, written ONLY by claw-auth. The
 * runtime pod is untouched — it keeps its own session lock as the last line of
 * defence (fail-open). This module is additive: with the feature flag off it is
 * inert and behaviour is exactly the legacy drop.
 *
 * Keys (all per conversation + agent; digital-twin adds a `:{twinUserScopeId}` suffix):
 *   claw:busy:{conversationId}:{agentSlug}       string  — presence = a run is active. PX TTL.
 *   sealed:claw:busymeta:{conversationId}:{agentSlug}   string  — slot owner record (signNote, {userId, sessionId}). PX TTL.
 *   sealed:claw:mq:{conversationId}:{agentSlug}         list    — FIFO of QueuedMessage records (signNote).
 *   sealed:claw:mq:seen:{conversationId}:{agentSlug}    set     — eventIds already enqueued (dedupe).
 */

import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { createLogger } from "../logger.js";
import type { RunToolLimit } from "xyne-claw-shared";
import { twinScopedKey } from "./twin-scope.js";
import type { CardClick } from "./transit.js";
import type { SpacesHistoryRequest } from "./data-plane.js";
import { readNote, signNote } from "./session-note.js";

const log = createLogger("message-queue");


/** Max messages held per conversation. Beyond this we reject with a notice. */
export const QUEUE_CAP = Number(process.env["CLAW_MSG_QUEUE_CAP"] ?? "10");

/**
 * How long the busy marker survives without a completion callback. This is the
 * backstop that unwedges a conversation if a run crashes and its /webhook/result
 * never fires (so the drain never runs). Must comfortably exceed the longest
 * expected run. The runtime session lock TTL is 15 min; we use 20 to outlast it.
 */
const BUSY_TTL_MS = Number(process.env["CLAW_MSG_QUEUE_BUSY_TTL_MS"] ?? String(20 * 60 * 1000));

/** Dedupe window for eventIds — comfortably longer than any queued wait. */
const SEEN_TTL_SEC = Number(process.env["CLAW_MSG_QUEUE_SEEN_TTL_SEC"] ?? String(60 * 60));

/** A waiting queue outlives no run: its messages carry the run's markers, which the data plane fills only until the run's own expiry. */
const QUEUE_TTL_SEC = 2 * 60 * 60;

// Every key is per conversation + agent, plus a twin owner suffix (see twinScopedKey).
const keyFor = (prefix: string) => (conversationId: string, agentSlug: string, twinUserScopeId?: string): string =>
  twinScopedKey(`${prefix}${conversationId}:${agentSlug}`, agentSlug, twinUserScopeId);

const busyKey = keyFor("claw:busy:");
const busyMetaKey = keyFor("sealed:claw:busymeta:");
const queueKey = keyFor("sealed:claw:mq:");
const oldQueueKey = keyFor("claw:mq:");
const seenKey = keyFor("sealed:claw:mq:seen:");

/**
 * A queued message carries exactly what /webhook/result needs to re-dispatch the
 * run to xyne-claw's /internal/run. It is intentionally minimal: the agent's
 * conversation context (thread memory) is preserved by the persisted claw
 * session, so we only replay the identity + task, not the full history/skills
 * payload. Parity with the full first-turn payload is a documented follow-up.
 */
export interface QueuedMessage {
  eventId: string;
  conversationId: string;
  channelId: string;
  channelName?: string;
  userId: string;
  senderName?: string;
  agentSlug: string;
  orgId?: string;
  workspaceId?: string;
  task: string;
  eventType: string;
  /** An agent's own run: the conversation its held text is sealed in (the drain starts the run there). */
  runConversationId?: string;
  /** The sender's device signature for this message's run (it names `eventId`, the Spaces
   *  message id): a queued message is the person's own, so it starts with their approval. */
  runApproval?: string;
  /** What else `runApproval` names, for a queued click on an agent's card (routes/flow-action.ts):
   *  the card's message (instead of `eventId`) and the click. */
  runMessage?: string;
  runCard?: CardClick;
  /** For an agent's own run, Spaces' note for it. Else Spaces' signed word for which agent the message or card went to (lib/transit.ts RunSigned):
   *  the data plane refuses `runApproval` without it. */
  spacesAgent?: string;
  /** A mention's sender, by their raw Spaces id: who may approve it again if `runApproval` ran out while it waited. */
  spacesUserId?: string;
  context?: string;
  spacesHistory?: SpacesHistoryRequest;
  resultForwardUrl?: string;
  resolveMentions?: boolean;
  /** Experiment context (/experiment). Carried so a lock-contention re-queue of
   *  an experiment epoch keeps its ledger tools on drain — xyne-claw injects
   *  experiment-ledger/-review/end-experiment ONLY when this reaches /run. */
  experiment?: {
    id: string;
    epoch: number;
    deadlineAt: string;
    focus?: string;
    mode?: "review";
  };
  /** /record-skill recording refs. Carried for the same reason as `experiment`:
   *  the redispatch rebuilds the /run payload field-by-field, and a dropped ref
   *  list re-binds NOTHING in Redis for the new sessionId — analyze-skill-recording
   *  then 404s ("No recordings are registered for this run") mid-conversation. */
  recordingRefs?: Array<{
    attachmentId: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
  }>;
  /**
   * True when this run's user ChatMessage was ALREADY persisted on its original
   * dispatch — set by the lock-contention re-queue (a run that dispatched, hit
   * "session_locked", and is retried). The drain re-dispatch must then pass
   * __skipUserMessagePersist so the retry does NOT create a duplicate user row
   * (which would surface as a second root message → a branch). Absent for a
   * proactively-queued mention that never dispatched (it SHOULD persist on drain).
   */
  alreadyPersisted?: boolean;
  /** The message is `userId`'s own (start-run.ts StartRunInput.startedByPerson). */
  startedByPerson?: boolean;
  /** How the run works (SessionContext.mode), as decided when the message came. */
  mode?: "plan" | "auto";
  /**
   * Digital-Twin FIFO scope (= mentionedUserId / twin owner). Drives per-user
   * key selection in enqueueMessage; the matching drain must pass the same
   * value. Absent for conversation/automation messages (2-part key).
   */
  twinUserScopeId?: string;
  /**
   * Byte-identical replay blobs for twin tags.
   * Unlike conversation-mode messages — which carry a thin task and re-derive
   * context on drain — these are enqueued BEFORE they ever dispatch, so the
   * full /internal/run body and the SessionContext (approval mode
   * preserved) are stored here and replayed verbatim on drain. NOTE: the
   * sessionContext carries a decrypted appToken (parity with RunRecoveryState,
   * which already persists the same in Redis) — never log this blob.
   */
  dispatchPayload?: Record<string, unknown>;
  sessionContext?: Record<string, unknown>;
  /** Defaults to "conversation" on drain when absent (legacy-safe). */
  responseMode?: "conversation" | "approval";
  /** Why this message is waiting. Used to distinguish explicit `/queue <msg>`
   *  from a normal busy-thread enqueue and from a same-user interrupt follow-up. */
  queueReason?: "busy" | "explicit_queue" | "interrupt_followup";
  /** Requested handling mode for the active run when this message was queued. */
  interruptMode?: "queue_only" | "interrupt_with_reply";
  /** Suppress the normal "queued" notice when another control path already
   *  posts a better acknowledgement. */
  suppressQueuedNotice?: boolean;
  /** The run's tool limit (xyne-claw-shared run-tool-limit.ts), carried so a run that starts again keeps it. */
  runToolLimit?: RunToolLimit;
  /** epoch ms when enqueued */
  ts: number;
}

export interface EnqueueResult {
  /** true when the message was appended to the queue */
  enqueued: boolean;
  /** 1-based position in the queue after enqueue (0 when not enqueued) */
  position: number;
  /** true when this eventId was already queued (idempotent no-op) */
  deduped: boolean;
  /** true when the queue was at capacity and the message was rejected */
  full: boolean;
}

/**
 * Try to become the active run for this conversation.
 * Returns a token on success (caller now owns the slot until releaseSlot /
 * TTL), or null when another run already holds it (caller should enqueue).
 *
 * Fail-open: if Redis is unreachable we return a token so dispatch proceeds and
 * the runtime session lock remains the safety net — we never block a first
 * message on a queue-infra outage.
 */
export async function tryAcquireSlot(conversationId: string, agentSlug: string, twinUserScopeId?: string, ownerUserId?: string): Promise<string | null> {
  if (!conversationId || !agentSlug) return `no-conv-${Date.now()}`;
  const token = `${process.env["POD_ID"] ?? "pod"}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const redis = redisService.getConnection();
    const res = await redis.set(busyKey(conversationId, agentSlug, twinUserScopeId), token, "PX", BUSY_TTL_MS, "NX");
    if (res === "OK" && ownerUserId) {
      const metaKey = busyMetaKey(conversationId, agentSlug, twinUserScopeId);
      await redis.set(metaKey, signNote(metaKey, { userId: ownerUserId }), "PX", BUSY_TTL_MS).catch(() => {});
    }
    return res === "OK" ? token : null;
  } catch (err) {
    log.warn("tryAcquireSlot failed — failing open (dispatch proceeds, runtime lock guards)", {
      conversationId,
      agentSlug,
      error: errMsg(err),
    });
    return `failopen-${Date.now()}`;
  }
}

interface SlotOwner {
  userId?: string;
  sessionId?: string;
}

export async function attachSlotSession(conversationId: string, agentSlug: string, sessionId: string, twinUserScopeId?: string): Promise<void> {
  if (!conversationId || !agentSlug || !sessionId) return;
  try {
    const redis = redisService.getConnection();
    const key = busyMetaKey(conversationId, agentSlug, twinUserScopeId);
    let owner: SlotOwner = {};
    try {
      owner = readNote<SlotOwner>(key, await redis.get(key)) ?? {};
    } catch { owner = {}; }
    if (owner.sessionId === sessionId) {
      await redis.pexpire(key, BUSY_TTL_MS).catch(() => {});
      return;
    }
    await redis.set(key, signNote(key, { ...owner, sessionId }), "PX", BUSY_TTL_MS);
  } catch (err) {
    log.warn("attachSlotSession failed", { conversationId, agentSlug, error: errMsg(err) });
  }
}

export async function getSlotOwner(conversationId: string, agentSlug: string, twinUserScopeId?: string): Promise<SlotOwner | null> {
  if (!conversationId || !agentSlug) return null;
  try {
    const redis = redisService.getConnection();
    const key = busyMetaKey(conversationId, agentSlug, twinUserScopeId);
    return readNote<SlotOwner>(key, await redis.get(key));
  } catch (err) {
    log.warn("getSlotOwner failed — treating as no owner (fail-safe)", { conversationId, agentSlug, error: errMsg(err) });
    return null;
  }
}

/**
 * Non-destructive check: is a run currently active for this conversation?
 * Reads the busy marker WITHOUT acquiring it — used by paths that must REFUSE
 * (not queue) when a run is in flight, e.g. plan-approval (approving mid-run
 * dispatches a second run that races the active one at the runtime session lock
 * → one dies "session_locked" and re-fires as a duplicate turn / branch).
 *
 * Fail-open (returns false on Redis error): an infra outage must not block every
 * approval — the runtime session lock is still the last line of defence.
 */
export async function isSlotBusy(conversationId: string, agentSlug: string, twinUserScopeId?: string): Promise<boolean> {
  if (!conversationId || !agentSlug) return false;
  try {
    const redis = redisService.getConnection();
    const v = await redis.get(busyKey(conversationId, agentSlug, twinUserScopeId));
    return v != null;
  } catch (err) {
    log.warn("isSlotBusy failed — assuming not busy (fail-open)", {
      conversationId,
      agentSlug,
      error: errMsg(err),
    });
    return false;
  }
}

/**
 * Refresh the busy TTL for a still-running conversation. Called on every
 * progress callback so a live run keeps owning its slot — this is what closes
 * the slot-theft window: as long as the active run is emitting progress, its
 * marker never TTL-expires, so a second message can't `SET NX` its way in and
 * a late finalizer can't release someone else's slot.
 *
 * When `token` is given, only refreshes if the slot is still ours (compare-and-
 * pexpire) — a stale run can't keep a newer owner's slot alive. Progress
 * callbacks don't carry the token; a token-less refresh is safe there because
 * emitting progress already proves the caller is the live run.
 */
export async function refreshSlot(conversationId: string, agentSlug: string, token?: string, twinUserScopeId?: string): Promise<void> {
  if (!conversationId || !agentSlug) return;
  try {
    const redis = redisService.getConnection();
    if (token) {
      await redis.eval(
        `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end`,
        1,
        busyKey(conversationId, agentSlug, twinUserScopeId),
        token,
        String(BUSY_TTL_MS),
      );
    } else {
      await redis.pexpire(busyKey(conversationId, agentSlug, twinUserScopeId), BUSY_TTL_MS);
    }
    await redis.pexpire(busyMetaKey(conversationId, agentSlug, twinUserScopeId), BUSY_TTL_MS).catch(() => {});
  } catch (err) {
    log.warn("refreshSlot failed", { conversationId, agentSlug, error: errMsg(err) });
  }
}

/**
 * Release the active-run marker. Idempotent.
 *
 * When `token` is provided, this is an OWNER-CHECKED release (compare-and-del):
 * it only deletes the marker if it still holds our token, so a run whose slot
 * already TTL-expired and was re-acquired by a newer run can't delete the newer
 * run's slot. Callers that hold the token (same-request dispatch-failure paths)
 * MUST pass it. The cross-request `/webhook/result` finalizer has no token and
 * releases unconditionally — safe because refreshSlot keeps a live run's slot
 * owned, so the finalizer that fires is the current owner.
 */
export async function releaseSlot(conversationId: string, agentSlug: string, token?: string, twinUserScopeId?: string): Promise<void> {
  if (!conversationId || !agentSlug) return;
  try {
    const redis = redisService.getConnection();
    if (token) {
      await redis.eval(
        `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`,
        1,
        busyKey(conversationId, agentSlug, twinUserScopeId),
        token,
      );
    } else {
      await redis.del(busyKey(conversationId, agentSlug, twinUserScopeId));
    }
    await redis.del(busyMetaKey(conversationId, agentSlug, twinUserScopeId)).catch(() => {});
  } catch (err) {
    log.warn("releaseSlot failed", { conversationId, agentSlug, error: errMsg(err) });
  }
}

// Atomic enqueue: dedupe on eventId, enforce cap, RPUSH. Returns
// { enqueued, position, deduped, full } encoded as an array from Lua.
//   KEYS[1] = queue list   KEYS[2] = seen set
//   ARGV[1] = eventId      ARGV[2] = the message (signNote)
//   ARGV[3] = cap          ARGV[4] = seen-set TTL seconds   ARGV[5] = list TTL seconds
const ENQUEUE_LUA = `
local isMember = redis.call('SISMEMBER', KEYS[2], ARGV[1])
if isMember == 1 then
  local depth = redis.call('LLEN', KEYS[1])
  return {0, depth, 1, 0}
end
local depth = redis.call('LLEN', KEYS[1])
if depth >= tonumber(ARGV[3]) then
  return {0, depth, 0, 1}
end
redis.call('RPUSH', KEYS[1], ARGV[2])
redis.call('SADD', KEYS[2], ARGV[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[5]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[4]))
local newDepth = redis.call('LLEN', KEYS[1])
return {1, newDepth, 0, 0}
`;

/**
 * Append a message to the conversation's FIFO queue.
 * Idempotent per eventId (a Spaces webhook retry won't double-enqueue).
 * Rejects when the queue is at QUEUE_CAP.
 */
export async function enqueueMessage(msg: QueuedMessage): Promise<EnqueueResult> {
  try {
    const redis = redisService.getConnection();
    const key = queueKey(msg.conversationId, msg.agentSlug, msg.twinUserScopeId);
    const raw = (await redis.eval(
      ENQUEUE_LUA,
      2,
      key,
      seenKey(msg.conversationId, msg.agentSlug, msg.twinUserScopeId),
      msg.eventId,
      signNote(key, msg),
      String(QUEUE_CAP),
      String(SEEN_TTL_SEC),
      String(QUEUE_TTL_SEC),
    )) as [number, number, number, number];
    return {
      enqueued: raw[0] === 1,
      position: raw[1] ?? 0,
      deduped: raw[2] === 1,
      full: raw[3] === 1,
    };
  } catch (err) {
    log.warn("enqueueMessage failed", {
      conversationId: msg.conversationId,
      agentSlug: msg.agentSlug,
      error: errMsg(err),
    });
    // Fail-closed on enqueue: report not-enqueued so the caller can tell the
    // user we couldn't queue it (better than a false "queued" promise).
    return { enqueued: false, position: 0, deduped: false, full: false };
  }
}

/** Pop (FIFO) the next queued message, or null when the queue is empty. An entry that doesn't open is dropped (`unread`) and the next one taken. */
export async function dequeueMessage(conversationId: string, agentSlug: string, twinUserScopeId?: string, unread?: () => void): Promise<QueuedMessage | null> {
  if (!conversationId || !agentSlug) return null;
  try {
    const redis = redisService.getConnection();
    const key = queueKey(conversationId, agentSlug, twinUserScopeId);
    for (;;) {
      const raw = await redis.lpop(key);
      if (raw === null) return null;
      const msg = readNote<QueuedMessage>(key, raw);
      if (msg) return msg;
      log.error("queued message dropped: it could not be read", { conversationId, agentSlug });
      unread?.();
    }
  } catch (err) {
    log.warn("dequeueMessage failed", { conversationId, agentSlug, error: errMsg(err) });
    return null;
  }
}

/** Drops the messages the release before sealed records left waiting here, which this one doesn't read; returns how many. */
export async function dropOldQueue(conversationId: string, agentSlug: string, twinUserScopeId?: string): Promise<number> {
  try {
    const key = oldQueueKey(conversationId, agentSlug, twinUserScopeId);
    const replies = await redisService.getConnection().multi().llen(key).del(key).exec();
    return Number(replies?.[0]?.[1] ?? 0);
  } catch (err) {
    log.warn("dropOldQueue failed", { conversationId, agentSlug, error: errMsg(err) });
    return 0;
  }
}

/**
 * Drop the WAITING messages for a conversation (the FIFO list + dedupe set),
 * WITHOUT touching the busy marker — the active run keeps running and keeps its
 * slot. Used by `/queue clear`. `/stop` handles cancelling the active run
 * separately. Returns the discarded messages: a queued automation's caller still waits for its result.
 */
export async function clearQueue(conversationId: string, agentSlug: string, twinUserScopeId?: string): Promise<QueuedMessage[]> {
  if (!conversationId || !agentSlug) return [];
  try {
    const redis = redisService.getConnection();
    const discarded = await peekQueue(conversationId, agentSlug, twinUserScopeId, QUEUE_CAP);
    await redis.del(queueKey(conversationId, agentSlug, twinUserScopeId), seenKey(conversationId, agentSlug, twinUserScopeId));
    return discarded;
  } catch (err) {
    log.warn("clearQueue failed", { conversationId, agentSlug, error: errMsg(err) });
    return [];
  }
}

/** Current queue depth for a conversation. */
export async function queueDepth(conversationId: string, agentSlug: string, twinUserScopeId?: string): Promise<number> {
  if (!conversationId || !agentSlug) return 0;
  try {
    const redis = redisService.getConnection();
    return await redis.llen(queueKey(conversationId, agentSlug, twinUserScopeId));
  } catch {
    return 0;
  }
}

/** Peek up to `n` queued messages without removing them (for /queue). */
export async function peekQueue(conversationId: string, agentSlug: string, twinUserScopeId?: string, n = QUEUE_CAP): Promise<QueuedMessage[]> {
  if (!conversationId || !agentSlug) return [];
  try {
    const redis = redisService.getConnection();
    const key = queueKey(conversationId, agentSlug, twinUserScopeId);
    const raws = await redis.lrange(key, 0, n - 1);
    return raws
      .map((r) => readNote<QueuedMessage>(key, r))
      .filter((m): m is QueuedMessage => m !== null);
  } catch (err) {
    log.warn("peekQueue failed", { conversationId, agentSlug, error: errMsg(err) });
    return [];
  }
}
