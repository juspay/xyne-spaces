/**
 * A conversation a Spaces caller holds with an agent that works as itself (lib/agent-owned-run.ts):
 * the Xyne Colleague in a call. Each turn is an agent-owned run streamed back as SSE; a turn that
 * arrives while one is running steers it (the earlier one wraps up and ends with `done`).
 * Mounted in routes/webhook.ts: POST /agent-conversation, /agent-conversation/cancel, and the
 * run's progress target, where the data plane posts the reply text (routes/run.ts /data-plane/stream).
 */
import { errorForLog } from "xyne-claw-shared/log-fields";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { z } from "zod";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { redisService } from "../redis.js";
import { eventReader, sealEvent } from "./channel-events.js";
import { agentRunRepository, chatMessageRepository } from "../repositories/index.js";
import { clawMetricsFields } from "../repositories/agentRunRepository.js";
import { runAs } from "../acl/principal.js";
import { agentPrincipal } from "../acl/identity.js";
import { AGENT_RUN_USER, agentConversationId } from "./agent-owned-run.js";
import { resolveAgentProviderConfigs } from "./agent-provider-config.js";
import { consumeAlreadyOpenStream } from "./consume-claw-stream.js";
import { PLATFORM_TEXT } from "./transit.js";
import { revealForDelivery, storedAnswer } from "./reveal-answer.js";
import { errMsg } from "./errors.js";
import { attachSlotSession, getSlotOwner, refreshSlot, releaseSlot, tryAcquireSlot } from "./message-queue.js";
import { cancelRun, interruptRun, openRunStream, type RunControlResult } from "./run-control.js";
import { sealHeld } from "./data-plane.js";
import { setSession } from "./session-context.js";
import { findAgentInstall, type SpacesAgentInstall } from "./spaces-agent-client.js";

const log = createLogger("agent-conversation");

/** Not "automation": that is a read-only job with its own sandbox, key and dedup (xyne-claw run.ts). */
export const AGENT_CONVERSATION_EVENT = "agent_conversation";
const PING_MS = 15_000;
const STEER_WAIT_MS = 20_000;
const CANCEL_WAIT_MS = 5_000;
const POLL_MS = 250;
// Lenient on purpose: a label also drops a malformed ref marker, never shows it.
const MARKER = /⟦ref:[^⟧]*⟧/g;

type Agent = Awaited<ReturnType<typeof prisma.agent.findMany>>[number];

/**
 * Of the agents named `agentSlug`, the one added to the workspace (its app installed there):
 * 403 when none is, 409 when more than one is.
 */
export async function agentInWorkspace(
  agentSlug: string,
  workspaceId: string,
): Promise<{ ok: true; agent: Agent; install: SpacesAgentInstall } | { ok: false; status: 403 | 409; error: string }> {
  const candidates = await prisma.agent.findMany({ where: { slug: agentSlug }, take: 50 });
  const inWorkspace = [];
  for (const candidate of candidates) {
    const install = await findAgentInstall(candidate.id, workspaceId);
    if (install) inWorkspace.push({ agent: candidate, install });
  }
  const found = inWorkspace[0];
  if (!found) return { ok: false, status: 403, error: `agent "${agentSlug}" is not added to this workspace` };
  if (inWorkspace.length > 1) return { ok: false, status: 409, error: `more than one agent "${agentSlug}" is added to this workspace` };
  return { ok: true, ...found };
}

const Target = z.object({
  agentSlug: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1),
  conversationKey: z.string().min(1).max(200),
});
const TurnBody = Target.extend({ message: z.string().trim().min(1).max(8000), context: z.string().max(60_000).optional(), clawRunAgent: z.string().max(8192).optional() });
const ToolFrame = z.object({ toolName: z.string(), status: z.enum(["running", "completed"]).catch("completed"), isError: z.boolean().optional() });

const progressChannel = (sessionId: string) => `sealed:claw:agent-conv:${sessionId}`;
/** The newest turn of the conversation: an older one still waiting for the slot gives up. */
const latestKey = (conversationId: string, agentSlug: string) => `claw:agent-conv:latest:${conversationId}:${agentSlug}`;
/** When Stop/Reset last ran: a turn that arrived before it and is still waiting must not start. */
const cancelKey = (conversationId: string, agentSlug: string) => `claw:agent-conv:cancel:${conversationId}:${agentSlug}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const redis = () => redisService.getConnection();
const notRunning = (r: RunControlResult) => r.status === 200 && r.body["status"] === "not_running";

/** Sessions of the agent's runs still active in the conversation. */
async function activeSessions(conversationId: string, agentSlug: string): Promise<string[]> {
  const owner = await getSlotOwner(conversationId, agentSlug);
  const rows = await agentRunRepository.listRunningByConversation(conversationId).catch(() => []);
  const ids = [owner?.sessionId, ...rows.filter((r) => r.agentSlug === agentSlug).map((r) => r.sessionId)];
  return [...new Set(ids.filter((id): id is string => !!id))];
}

/**
 * Every run answered not_running and the owner has no running row: the slot outlived its pod
 * (nothing else frees it before BUSY_TTL, 20 min), so it is released. With `checked`, only when the
 * owner is one of those runs: a Stop must not free the slot a new turn has just taken.
 */
async function releaseIfOrphaned(conversationId: string, agentSlug: string, results: RunControlResult[], checked?: string[]): Promise<boolean> {
  if (!results.every(notRunning)) return false;
  const owner = await getSlotOwner(conversationId, agentSlug);
  if (checked && !(owner?.sessionId && checked.includes(owner.sessionId))) return false;
  const row = owner?.sessionId ? await agentRunRepository.findBySessionId(owner.sessionId).catch(() => undefined) : null;
  if (row === undefined || row?.status === "running") return false;
  log.warn(`[agent-conversation] releasing an orphaned slot conversation=${conversationId} owner=${owner?.sessionId ?? "-"}`);
  await releaseSlot(conversationId, agentSlug);
  return true;
}

type Waiter = { sessionId: string; signal: AbortSignal };
type Turn = { token: string; steered: boolean } | { refused: string };
const SUPERSEDED = Symbol("superseded");

async function acquireWithin(conversationId: string, agentSlug: string, ms: number, w: Waiter): Promise<string | typeof SUPERSEDED | null> {
  for (const until = Date.now() + ms; Date.now() < until && !w.signal.aborted; ) {
    await sleep(POLL_MS);
    const latest = await redis().get(latestKey(conversationId, agentSlug)).catch(() => null);
    if (latest && latest !== w.sessionId) return SUPERSEDED;
    const token = await tryAcquireSlot(conversationId, agentSlug, undefined, AGENT_RUN_USER);
    if (token) return token;
  }
  return null;
}

/** Take the conversation's slot; a running turn is asked to wrap up first, then cancelled. The newest waiting turn wins. */
async function takeTurn(conversationId: string, agentSlug: string, w: Waiter): Promise<Turn> {
  await redis().set(latestKey(conversationId, agentSlug), w.sessionId, "EX", 120).catch(() => {});
  const free = await tryAcquireSlot(conversationId, agentSlug, undefined, AGENT_RUN_USER);
  if (free) return { token: free, steered: false };
  const asked: string[] = [];
  const results: RunControlResult[] = [];
  const interruptNew = async () => {
    const fresh = (await activeSessions(conversationId, agentSlug)).filter((sid) => !asked.includes(sid));
    asked.push(...fresh);
    results.push(...(await Promise.all(fresh.map((sid) => interruptRun(sid, AGENT_RUN_USER)))));
    return fresh.length > 0;
  };
  await interruptNew();
  let token = await acquireWithin(conversationId, agentSlug, STEER_WAIT_MS, w);
  // The slot changed hands during the wait (to a turn this one superseded): that turn wraps up too.
  if (token === null && !w.signal.aborted && (await interruptNew())) token = await acquireWithin(conversationId, agentSlug, STEER_WAIT_MS, w);
  if (token === null && !w.signal.aborted) {
    results.push(...(await Promise.all(asked.map((sid) => cancelRun(sid, AGENT_RUN_USER)))));
    token = await acquireWithin(conversationId, agentSlug, CANCEL_WAIT_MS, w);
    if (token === null && (await releaseIfOrphaned(conversationId, agentSlug, results))) {
      token = await tryAcquireSlot(conversationId, agentSlug, undefined, AGENT_RUN_USER);
    }
  }
  if (token === SUPERSEDED) return { refused: "superseded" };
  // Only a run that was really interrupted counts: a turn that just finished still holds the slot while it finalizes.
  return token ? { token, steered: results.some((r) => !notRunning(r)) } : { refused: "the conversation's earlier turn is still running" };
}

async function cancelledSince(conversationId: string, agentSlug: string, arrivedAt: number): Promise<boolean> {
  return Number(await redis().get(cancelKey(conversationId, agentSlug)).catch(() => null)) > arrivedAt;
}

/** POST /agent-conversation — one turn; see the interface in the Xyne Colleague spec. */
export async function handleAgentConversationTurn(req: Request, res: Response): Promise<void> {
  const parsed = TurnBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "agentSlug, workspaceId, conversationKey (1-200) and message (1-8000) are required; context is at most 60000" });
    return;
  }
  const arrivedAt = Date.now();
  const { agentSlug, workspaceId, conversationKey, message, context, clawRunAgent } = parsed.data;
  const found = await agentInWorkspace(agentSlug, workspaceId);
  if (!found.ok) {
    res.status(found.status).json({ error: found.error });
    return;
  }
  const { agent, install } = found;
  // The turn is the agent's own run (lib/agent-owned-run.ts): its rows are the agent's, in its org.
  const sessionId = `conv-${randomUUID().replaceAll("-", "")}`;
  const principal = agentPrincipal(agent.orgId, agent.slug, sessionId, workspaceId);
  await runAs(principal, async () => {
    // Everyone in the call hears the answer: only an agent anyone may call (as routes/agent-proactivity.ts).
    if (!agent.enabled || !isAgentInvocableBy(agent.config as Record<string, unknown> | null, null)) {
      res.status(403).json({ error: `agent "${agent.slug}" is ${agent.enabled ? "not open to everyone" : "disabled"}` });
      return;
    }
    const conversationId = agentConversationId(conversationKey);
    const abort = new AbortController();
    let dispatched = false;
    let settled = false;
    // "close" fires from the socket's context, which has no principal: the cancel runs as the turn's.
    res.on("close", () => runAs(principal, () => {
      abort.abort();
      // The caller left mid-run: aborting the fetch alone leaves the runtime run going with no callback.
      if (dispatched && !settled) {
        settled = true;
        void cancelRun(sessionId, AGENT_RUN_USER).catch((err: unknown) => log.warn(`[agent-conversation] cancel on disconnect failed session=${sessionId}: ${errMsg(err)}`));
      }
    }));
    const turn = await takeTurn(conversationId, agent.slug, { sessionId, signal: abort.signal });
    if ("refused" in turn || abort.signal.aborted || (await cancelledSince(conversationId, agent.slug, arrivedAt))) {
      if ("token" in turn) await releaseSlot(conversationId, agent.slug, turn.token);
      if (!abort.signal.aborted) res.status(409).json({ error: "refused" in turn ? turn.refused : "cancelled" });
      return;
    }

    const sub = redis().duplicate();
    sub.on("error", (err: Error) => log.warn(`[agent-conversation] events connection: ${errMsg(err)}`));
    let ping: NodeJS.Timeout | undefined;
    let open = false;
    const send = (event: string, data: unknown) => {
      if (open && !res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      await attachSlotSession(conversationId, agent.slug, sessionId);
      // Subscribed before the run starts so no reply text is missed, whichever pod the data plane posts to.
      const early: string[] = [];
      const readEvent = eventReader();
      sub.on("message", (channel: string, raw: string) => {
        const delta = readEvent<string>(channel, raw);
        if (delta === undefined) return;
        if (open) send("text", { delta });
        else early.push(delta);
      });
      try {
        await sub.subscribe(progressChannel(sessionId));
      } catch (err) {
        log.warn(`[agent-conversation] relay subscribe failed session=${sessionId}: ${errMsg(err)}`);
        res.status(503).json({ error: "redis unavailable" });
        return;
      }
      // The message is held text of this conversation: the session, the run and the queues carry its marker, which the data plane fills for the run.
      const [task] = await sealHeld({ orgId: agent.orgId, userId: AGENT_RUN_USER, agentId: agent.id, conversationId }, [message], "held");
      // Before dispatch: the MCP listing reads it to serve Spaces as the agent's bot (routes/mcp.ts resolveAppModeSwap).
      const bot = { clawAgentId: agent.id, workspaceId };
      await setSession(sessionId, {
        mentionedUserId: install.botUserId,
        senderId: AGENT_RUN_USER,
        senderName: agent.name,
        channelId: "",
        channelName: "",
        conversationId,
        workspaceId,
        task: task!,
        agentId: agent.id,
        agentOrgId: agent.orgId,
        agentSlug: agent.slug,
        agentName: agent.name,
        responseMode: "conversation",
        bot,
        spacesAppId: agent.spacesAppId ?? "",
        spacesAppUserId: install.botUserId,
        rootAgentSlug: agent.slug,
        isAutomation: true,
      });
      const { providerConfigs, providerOrder, parent } = await resolveAgentProviderConfigs(agent);
      dispatched = true;
      const opened = await openRunStream(
        {
          sessionId,
          agentSlug: agent.slug,
          orgId: agent.orgId,
          task: task!,
          eventType: AGENT_CONVERSATION_EVENT,
          conversationId,
          workspaceId,
          __skipUserMessagePersist: true,
          ...(context ? { context } : {}),
          ...(parent ? { provider: parent } : {}),
          ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
          ...(providerOrder.length > 1 ? { providerOrder } : {}),
          progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/agent-conversation/${sessionId}/progress`,
        },
        { userId: AGENT_RUN_USER, signal: abort.signal, spacesAgent: clawRunAgent },
      );
      if (!opened.ok) {
        log.warn(`[agent-conversation] run refused session=${sessionId} status=${opened.status}: ${opened.code ?? errorForLog(opened.error)}`);
        res.status(opened.status >= 500 ? 503 : opened.status).json({ error: "the agent could not start this turn" });
        return;
      }
      // A Stop that landed while the run was being opened found nothing to cancel yet.
      if (await cancelledSince(conversationId, agent.slug, arrivedAt)) void cancelRun(sessionId, AGENT_RUN_USER).catch(() => {});
      // The turn's user row is written here (not by start-run) so the answer can be parented to it, as dailyBrief does.
      const userMessage = await chatMessageRepository
        .create({ conversationId, agentSlug: agent.slug, userId: AGENT_RUN_USER, role: "user", content: opened.task, status: "completed", orgId: agent.orgId })
        .catch(() => null);

      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      open = true;
      send("started", { sessionId, conversationId, steered: turn.steered });
      for (const delta of early.splice(0)) send("text", { delta });
      ping = setInterval(() => {
        if (open && !res.writableEnded) res.write(": ping\n\n");
        void refreshSlot(conversationId, agent.slug, turn.token);
      }, PING_MS);

      const out = await consumeAlreadyOpenStream(opened.stream, {
        onProgressLabel: (_sid, payload) => {
          const text = (payload.toolLabel ?? "").replace(MARKER, "").trim();
          if (text) send("label", { text });
        },
        onInvocation: (_sid, invocation) => {
          const tool = ToolFrame.safeParse(invocation);
          if (tool.success) send("tool", { name: tool.data.toolName, status: tool.data.status, ...(tool.data.isError ? { isError: true } : {}) });
        },
      });
      const done = out.result && (await storedAnswer(sessionId, out.result));
      if (!done) {
        // run-control already failed the run row (postBrokenSseTerminalCallback).
        log.warn(`[agent-conversation] stream ended without done session=${sessionId}: ${out.errorReason ?? "-"}`);
        send("error", { message: "the run ended without a result" });
        return;
      }
      const shown = await revealForDelivery(sessionId, done).catch((err: unknown) => {
        log.warn(`[agent-conversation] answer reveal failed session=${sessionId}: ${errMsg(err)}`);
        return null;
      });
      const text = typeof done["result"] === "string" ? done["result"] : undefined;
      const shownText = typeof shown?.["result"] === "string" ? shown["result"] : undefined;
      const error = done.status === "completed" ? undefined : typeof done["error"] === "string" ? done["error"] : done.status;
      // Never the stored markers as the reply: the run is still stored and closed below.
      if (shown) send("done", { status: done.status, ...(shownText ? { text: shownText } : {}), ...(error ? { error } : {}) });
      else send("error", { message: "the answer could not be opened" });
      settled = true;
      open = false;
      res.end();
      // Nothing else finalizes an SSE run: close it as services/dailyBrief.ts does.
      const answer = await chatMessageRepository
        .create({ conversationId, agentSlug: agent.slug, userId: AGENT_RUN_USER, role: "assistant", content: text ?? (error ? PLATFORM_TEXT.runFailed : ""), status: done.status, orgId: agent.orgId, parentId: userMessage?.id ?? null })
        .catch(() => null);
      await agentRunRepository
        .finalize(sessionId, {
          status: done.status,
          ...(done.status === "completed" ? { result: text ?? "" } : { error: error ?? null, result: text ?? null }),
          ...clawMetricsFields(done),
          ...(answer ? { chatMessageId: answer.id } : {}),
        })
        .catch((err) => log.warn(`[agent-conversation] finalize failed session=${sessionId}: ${errMsg(err)}`));
    } catch (err) {
      log.error(`[agent-conversation] turn failed session=${sessionId}: ${errMsg(err)}`);
      if (!res.headersSent) res.status(503).json({ error: "the agent service is unavailable" });
      else send("error", { message: "stream failed" });
    } finally {
      open = false;
      settled = true; // our own end of the response is not a client drop
      clearInterval(ping);
      sub.disconnect();
      await releaseSlot(conversationId, agent.slug, turn.token);
      if (res.headersSent && !res.writableEnded) res.end();
    }
  });
}

/** POST /agent-conversation/cancel — cancel the conversation's running turn(s). */
export async function handleAgentConversationCancel(req: Request, res: Response): Promise<void> {
  const parsed = Target.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "agentSlug, workspaceId and conversationKey (1-200) are required" });
    return;
  }
  const found = await agentInWorkspace(parsed.data.agentSlug, parsed.data.workspaceId);
  if (!found.ok) {
    res.status(found.status).json({ error: found.error });
    return;
  }
  const conversationId = agentConversationId(parsed.data.conversationKey);
  const slug = found.agent.slug;
  await runAs(agentPrincipal(found.agent.orgId, slug, `cancel-${randomUUID()}`), async () => {
    await redis().set(cancelKey(conversationId, slug), String(Date.now()), "EX", 60).catch(() => {});
    const sessions = await activeSessions(conversationId, slug);
    const results = await Promise.all(sessions.map((sid) => cancelRun(sid, AGENT_RUN_USER)));
    await releaseIfOrphaned(conversationId, slug, results, sessions);
    res.json({ cancelled: results.filter((r) => r.status === 200 && !notRunning(r)).length });
  });
}

/** The run's progress target (POST /webhook/agent-conversation/:sessionId/progress). */
export async function handleAgentConversationProgress(req: Request<{ sessionId: string }>, res: Response): Promise<void> {
  await relayAgentConversationProgress(req.params.sessionId, req.body);
  res.json({ success: true });
}

/** The reply's text (not its thinking) to the turn's stream, on whichever pod holds it. */
export async function relayAgentConversationProgress(sessionId: string, body: unknown): Promise<void> {
  const delta = (body as { textDelta?: unknown } | undefined)?.textDelta;
  if (typeof delta === "string" && delta) {
    // Awaited, so the data plane's next post can't overtake this one through another pod.
    await redis()
      .publish(progressChannel(sessionId), sealEvent(progressChannel(sessionId), delta))
      .catch((err) => log.warn(`[agent-conversation] relay publish failed session=${sessionId}: ${errMsg(err)}`));
  }
}
