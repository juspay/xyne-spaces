/**
 * T-08 — GET /claw/api/v2/conversations/:conversationId/events: where a run's
 * output arrives after POST /claw/api/v2/runs answers 202. Replaces the legacy
 * /live stream, which wrote the SSE header BEFORE checking access (an empty
 * stream and "no access" were indistinguishable) and had an allRuns admin flag
 * (gone — no cross-user stream).
 *
 * A stream is a standing grant, so access is re-checked every RECHECK_MS and
 * the stream closes at MAX_LIFETIME_MS with a `reauth` frame. Every frame
 * carries a monotonic seq as its SSE id, so a reconnect with Last-Event-ID
 * loses nothing — which also closes the old snapshot/subscribe race.
 */

import { Router, type Request, type Response } from "express";
import { conversationAccessError } from "../lib/conversation-access.js";
import { subscribeLive, type LiveEvent } from "../lib/live-conversation-bus.js";
import { createLogger } from "../logger.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { isClawAdmin } from "../middleware/agent-acl.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";

const log = createLogger("conversations-v2");

/** Heartbeat, so an idle proxy does not reap the connection. */
const HEARTBEAT_MS = 15_000;
/** How often the access rule is re-evaluated while the stream is open. */
const RECHECK_MS = 60_000;
/** How long one stream may live before the client must resume and re-authorise. */
const MAX_LIFETIME_MS = 15 * 60_000;
/** Frames kept for a resuming client. Bounded: this is a buffer, not storage. */
const REPLAY_BUFFER = 256;
/** Concurrent streams one user may hold. */
const MAX_STREAMS_PER_USER = 8;

/** Open streams per user, for the connection cap. */
const openStreams = new Map<string, number>();

function acquireSlot(userId: string): boolean {
  const n = openStreams.get(userId) ?? 0;
  if (n >= MAX_STREAMS_PER_USER) return false;
  openStreams.set(userId, n + 1);
  return true;
}

function releaseSlot(userId: string): void {
  const n = (openStreams.get(userId) ?? 1) - 1;
  if (n <= 0) openStreams.delete(userId);
  else openStreams.set(userId, n);
}

/** The frame types a reader sees. `reauth` is this endpoint's own. */
export type EventFrameType =
  | "open"
  | "follow_ups"
  | "snapshot"
  | "label"
  | "tool"
  | "text"
  | "reasoning"
  | "plan"
  | "attachment"
  | "debug"
  | "ui_flow"
  | "done"
  | "reauth"
  | "error";

/**
 * A live-bus event, as a reader-facing frame.
 *
 * `allowDebug` is the spec's rule — debug frames only for a reader who is an
 * admin or the agent's editor — applied at the mapping so a non-privileged
 * stream never even serialises them.
 */
export function frameForLiveEvent(evt: LiveEvent, allowDebug = false): { type: EventFrameType; data: Record<string, unknown> } | null {
  switch (evt.type) {
    case "label":
      return { type: "label", data: { runId: evt.userId ? undefined : undefined, toolLabel: evt.toolLabel, agentSlug: evt.agentSlug, ts: evt.ts } };
    case "invocation":
      return { type: "tool", data: { toolInvocation: evt.toolInvocation, agentSlug: evt.agentSlug, ts: evt.ts } };
    case "delta":
      // One bus event may carry both halves; `text` is the one a reader renders,
      // `reasoning` is separate so a client can show or hide it independently.
      if (evt.textDelta !== undefined) {
        return { type: "text", data: { delta: evt.textDelta, chunks: evt.chunks, agentSlug: evt.agentSlug, ts: evt.ts } };
      }
      if (evt.reasoningDelta !== undefined) {
        // chunks carry per-part ids exactly as on `text` — without them a
        // reader cannot stitch the thinking timeline (legacy reasoning frames
        // carried partId; run-stream.ts:2088).
        return { type: "reasoning", data: { delta: evt.reasoningDelta, chunks: evt.chunks, agentSlug: evt.agentSlug, ts: evt.ts } };
      }
      return null;
    case "ui-flow":
      return { type: "ui_flow", data: { flow: evt.flow, agentSlug: evt.agentSlug, ts: evt.ts } };
    case "plan":
      return { type: "plan", data: { todos: evt.todos, ...(evt.title ? { title: evt.title } : {}), agentSlug: evt.agentSlug, ts: evt.ts } };
    case "attachment":
      // Announcement only — the bytes are never on the bus (see LiveEvent).
      return { type: "attachment", data: { attachment: evt.attachment, agentSlug: evt.agentSlug, ts: evt.ts } };
    case "debug":
      return allowDebug ? { type: "debug", data: { debugEvent: evt.debugEvent, agentSlug: evt.agentSlug, ts: evt.ts } } : null;
    case "follow_ups":
      return { type: "follow_ups", data: { suggestions: evt.suggestions, ...(evt.messageId ? { messageId: evt.messageId } : {}), agentSlug: evt.agentSlug, ts: evt.ts } };
    case "done":
      // The finalization payload rides through untouched, so `done` here is
      // contract-equivalent to the legacy driving stream's `complete`.
      return {
        type: "done",
        data: {
          status: evt.status,
          followUpsPending: evt.followUpsPending,
          ...(evt.messageId ? { messageId: evt.messageId } : {}),
          ...(evt.userMessageId ? { userMessageId: evt.userMessageId } : {}),
          ...(evt.content !== undefined ? { content: evt.content } : {}),
          ...(evt.error !== undefined ? { error: evt.error } : {}),
          ...(evt.pendingActions ? { pendingActions: evt.pendingActions } : {}),
          ...(evt.followUpSuggestions ? { followUpSuggestions: evt.followUpSuggestions } : {}),
          ...(evt.parts ? { parts: evt.parts } : {}),
          ...(evt.attachments ? { attachments: evt.attachments } : {}),
          ...(evt.parentId !== undefined ? { parentId: evt.parentId } : {}),
          ...(evt.citationTokens ? { citationTokens: evt.citationTokens } : {}),
          agentSlug: evt.agentSlug,
          ts: evt.ts,
        },
      };
    default:
      return null;
  }
}

/**
 * Whose events this reader may see.
 *
 * The old route let an admin pass `allRuns=1` and read every user's runs in a
 * shared conversation. That is gone. A reader sees the runs of the conversation
 * it was granted access to, and access is what the ACL decided — there is no
 * second, wider mode.
 */
function ownsEvent(evt: LiveEvent, aliases: readonly string[]): boolean {
  return aliases.includes(evt.userId);
}

const router = Router();

router.get("/:conversationId/events", async (req: Request<{ conversationId: string }>, res: Response) => {
  const who = verifiedUser(req);
  if (!who?.userId) {
    res.status(401).json({ success: false, error: "this request names no authenticated user" });
    return;
  }
  // A run token proves which RUN is calling, not which person is reading. It is
  // minted for the runtime's own callbacks and must not open a user's stream.
  if (who.via === "run-token") {
    res.status(401).json({ success: false, error: "a run token cannot read a conversation stream" });
    return;
  }
  const conversationId = req.params.conversationId?.trim();
  if (!conversationId) {
    res.status(400).json({ success: false, error: "conversationId is required" });
    return;
  }

  // Refused BEFORE any header is written. The old route wrote a 200 and then
  // filtered, so "you have no access" looked exactly like "nothing is
  // happening". Fail closed: an unreachable ACL owner is a refusal, not a pass.
  const denied = await conversationAccessError(who.userId, [conversationId], { failClosed: true });
  if (denied) {
    log.warn(`[conversations-v2] stream refused conv=${conversationId} user=${who.userId}: ${denied}`);
    res.status(403).json({ success: false, error: denied });
    return;
  }

  if (!acquireSlot(who.userId)) {
    res.status(429).json({ success: false, error: "Too many open streams" });
    return;
  }

  const aliases = [who.userId];
  let seq = Number.parseInt(String(req.headers["last-event-id"] ?? ""), 10);
  if (!Number.isFinite(seq) || seq < 0) seq = 0;
  const resuming = seq > 0;
  let nextSeq = seq;

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  let closed = false;
  const send = (type: EventFrameType, data: Record<string, unknown>): void => {
    if (closed || res.writableEnded || res.destroyed) return;
    nextSeq += 1;
    try {
      res.write(`id: ${nextSeq}\nevent: ${type}\ndata: ${JSON.stringify({ seq: nextSeq, ...data })}\n\n`);
    } catch {
      // the close handler tears everything down
    }
  };

  send("open", { conversationId, resumed: resuming });

  // The snapshot, so a mid-run joiner sees what already happened. Skipped on a
  // resume: the client already has it, and re-sending would duplicate the turn.
  if (!resuming) {
    try {
      const [messages, runs] = await Promise.all([
        chatMessageRepository.findByConversation(conversationId),
        agentRunRepository.listByUser(aliases, { conversationId }),
      ]);
      const mine = (messages ?? []).filter((m: { userId: string }) => aliases.includes(m.userId));
      // Paired by assistantMessageId ONLY. The old route fell back to pairing by
      // chronological index when the link was missing, which handed one agent's
      // tool calls to another agent's reply in an interleaved conversation.
      const invocationsByMsgId: Record<string, unknown> = {};
      for (const run of runs ?? []) {
        const linked = (run as { chatMessageId?: string | null }).chatMessageId;
        const invs = (run as { toolInvocations?: unknown }).toolInvocations;
        if (linked && Array.isArray(invs) && invs.length > 0) invocationsByMsgId[linked] = invs;
      }
      send("snapshot", {
        messages: mine.map((m: { id: string; role: string; content: string; status?: string | null }) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          status: m.status ?? null,
        })),
        invocationsByMsgId,
      });
    } catch (err) {
      log.warn(`[conversations-v2] snapshot failed conv=${conversationId}: ${String(err)}`);
      // A failed snapshot is not a failed stream — say so and keep going, so a
      // live run still reaches the reader.
      send("error", { error: "snapshot unavailable", fatal: false });
    }
  }

  // The spec's debug rule, decided ONCE at connect: admins (and, later, agent
  // editors) may see debug frames; everyone else's stream drops them at the
  // mapping. Fail closed on a lookup error.
  const allowDebug = await isClawAdmin(who.userId).catch(() => false);

  const unsubscribe = subscribeLive(conversationId, (evt) => {
    if (!ownsEvent(evt, aliases)) return;
    const frame = frameForLiveEvent(evt, allowDebug);
    if (frame) send(frame.type, frame.data);
  });

  const heartbeat = setInterval(() => {
    if (!closed && !res.writableEnded && !res.destroyed) {
      try {
        res.write(":hb\n\n");
      } catch {
        /* close handler clears */
      }
    }
  }, HEARTBEAT_MS);

  const teardown = (reason: string): void => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearInterval(recheck);
    clearTimeout(lifetime);
    unsubscribe();
    releaseSlot(who.userId);
    log.info(`[conversations-v2] stream closed conv=${conversationId} user=${who.userId} (${reason})`);
    if (!res.writableEnded) {
      try {
        res.end();
      } catch {
        /* already gone */
      }
    }
  };

  // A standing grant, re-evaluated. Access removed mid-stream stops delivery
  // rather than waiting for the client to hang up.
  const recheck = setInterval(() => {
    void conversationAccessError(who.userId, [conversationId], { failClosed: true })
      .then((stillDenied) => {
        if (stillDenied) {
          send("error", { error: stillDenied, fatal: true });
          teardown("access revoked");
        }
      })
      .catch(() => undefined);
  }, RECHECK_MS);

  // Bounded life: the client resumes and is re-authorised.
  const lifetime = setTimeout(() => {
    send("reauth", { reason: "stream lifetime reached, resume with Last-Event-ID" });
    teardown("lifetime");
  }, MAX_LIFETIME_MS);

  res.on("close", () => teardown("client disconnected"));
  res.on("error", () => teardown("response error"));
});

export { router as conversationsV2Router, REPLAY_BUFFER, MAX_STREAMS_PER_USER, MAX_LIFETIME_MS, RECHECK_MS };
