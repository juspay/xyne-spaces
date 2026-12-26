import { createHmac, timingSafeEqual } from "node:crypto";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { redisService } from "../redis.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { userIdAliasesFor } from "./users-jit.js";

/**
 * The run a live result stream belongs to (run-stream's streamId, agent-chat's callbackId),
 * recorded before the run is dispatched, across pods: its session, user, org, conversation,
 * agent and placeholder message. A result or progress post carries its run's token
 * (requireResultToken), so it reaches only the stream bound to that run, and that run's
 * conversation and placeholder.
 */
export interface BoundRun {
  sid: string;
  userId: string;
  orgId: string;
  conversationId: string;
  agentSlug: string;
  assistantMessageId?: string;
  /** The turn's leading command (chatCommand), plain: the stored task is a marker. */
  command?: string;
}

const key = (streamId: string) => `claw:result-stream:${streamId}`;

/** As long as a run's result is taken: its token's 6 h and the 24 h grace (session-tokens.ts). */
const BOUND_SECONDS = 31 * 3600;

/**
 * The runtime shares this Redis, so a record is sealed with a key only claw-auth holds, over
 * the stream it is for: one can't be written, or moved to another stream.
 */
const seal = (streamId: string, body: string) =>
  createHmac("sha256", createHmac("sha256", CONFIG.sessionSigningKey).update("claw:result-stream").digest())
    .update(`${streamId}\n${body}`)
    .digest("base64url");

/** Records read on this pod, for a minute: a run posts many deltas, and a record never changes. */
const recent = new Map<string, { run: BoundRun; at: number }>();

/**
 * Before the run is dispatched: `streamId` is `run`'s. Throws when Redis can't record it, so the
 * run doesn't start with a stream no result could prove its own.
 */
export async function bindRun(streamId: string, run: BoundRun): Promise<void> {
  const body = Buffer.from(JSON.stringify(run)).toString("base64url");
  await redisService.getConnection().set(key(streamId), `v2.${body}.${seal(streamId, body)}`, "EX", BOUND_SECONDS);
}

/** Forgets `streamId`, whose run was refused before it started: no result will come. */
export async function unbindRun(streamId: string): Promise<void> {
  await redisService.getConnection().del(key(streamId));
}

/**
 * The run `streamId` is bound to, for a post whose token names session `sid`; null when it
 * can't be told yet (the caller answers 503 and claw retries). Throws when Redis can't say.
 *
 * Until the release after this one, a stream the earlier release started (bound by session
 * only, or not bound at all) is completed from its run's row, with the placeholder `hint`
 * from its URL when that is an assistant message of the run's user in the run's conversation.
 */
export async function boundRun(streamId: string, sid: string, hint?: string): Promise<BoundRun | null> {
  const hit = recent.get(streamId);
  if (hit && Date.now() - hit.at < 60_000) return hit.run;
  const raw = await redisService.getConnection().get(key(streamId));
  let run: BoundRun | null = null;
  if (raw?.startsWith("v2.")) {
    const [, body = "", mac = ""] = raw.split(".");
    const want = Buffer.from(seal(streamId, body));
    if (want.length === mac.length && timingSafeEqual(want, Buffer.from(mac))) {
      try {
        run = JSON.parse(Buffer.from(body, "base64url").toString()) as BoundRun;
      } catch {
        run = null;
      }
    }
    if (!run) return null;
  } else {
    const owner = raw ?? sid;
    const row = await agentRunRepository.findBySessionId(owner);
    if (!row?.conversationId) return null;
    const ownHint = hint && (await chatMessageRepository.isRunPlaceholder(hint, row.conversationId, await userIdAliasesFor(row.userId)));
    run = { sid: owner, userId: row.userId, orgId: row.orgId, conversationId: row.conversationId, agentSlug: row.agentSlug, ...(ownHint ? { assistantMessageId: hint } : {}) };
  }
  recent.set(streamId, { run, at: Date.now() });
  if (recent.size > 5000) recent.delete(recent.keys().next().value!);
  return run;
}

const DESK_CANVAS_PREFIX = "desk-canvas-";

/** The desk canvas a conversation id names (`desk-canvas-<canvasId>`), if it names one. */
export function deskCanvasOf(conversationId: string | null | undefined): string | undefined {
  return conversationId?.startsWith(DESK_CANVAS_PREFIX) ? conversationId.slice(DESK_CANVAS_PREFIX.length) || undefined : undefined;
}

/**
 * Whether run `sid` generates desk canvas `canvasId`: its AgentRun row's binding, written before
 * it was dispatched (a retry's copied from its root). An agent's own run has a conversation of its
 * own (lib/agent-owned-run.ts), so its conversation can't say.
 */
export async function isCanvasRun(sid: string, canvasId: string): Promise<boolean> {
  const run = await prisma.agentRun.findUnique({ where: { sessionId: sid }, select: { canvasConversationId: true } });
  return deskCanvasOf(run?.canvasConversationId) === canvasId;
}
