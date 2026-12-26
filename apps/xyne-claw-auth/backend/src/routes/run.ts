import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import { randomUUID } from "crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { internalFetch } from "../lib/safe-fetch.js";
import { agentRepository, chatMessageRepository, agentRunRepository, chatAttachmentRepository } from "../repositories/index.js";
import { clawMetricsFields, type FinalizeRunInput } from "../repositories/agentRunRepository.js";
import { gcsService } from "../services/storageService.js";
import { resolveCallableAgentSpecForOrchestratorCall } from "../lib/callable-agent-resolver.js";

import { mintSessionToken, verifySessionToken } from "../lib/session-tokens.js";
import { redisService } from "../redis.js";
import {
  requireAuth,
  requireResultToken,
  requireAgentRun,
  requireAgentRunOrEnded,
} from "../middleware/require-auth.js";
import { addRunCredentials, claimTicketFor, DataPlaneError, progressTargetFor } from "../lib/data-plane.js";
import { endReplyStream, forwardReplyDeltas, markReplyStreaming, ReplyDelta } from "../lib/data-plane-reply.js";
import { z } from "zod";
import { resolveAgentSpacesAuth } from "../surfaces/spaces/user-auth.js";

import { createLogger } from "../logger.js";
import { isSpacesWebhookProgressUrl } from "../lib/run-bridge.js";
import {
  RECORDING_REF_PREFIX,
  RECORDING_MAX_BYTES,
  type RunRecordingRef,
} from "../lib/start-run.js";
import { requireRuntime, requireService } from "../lib/service-assertion.js";
import { revealAnswerBody } from "../lib/reveal-answer.js";
import { PLATFORM_TEXT } from "../lib/transit.js";
import { cancelRun } from "../lib/run-control.js";
import { runFinished } from "../lib/run-ended.js";
import { guard } from "../acl/guard.js";
import { currentPrincipal, isPerson, type Principal } from "../acl/principal.js";
import * as conversation from "../acl/policies/conversation.js";
import * as session from "../acl/policies/session.js";
import * as agentAcl from "../acl/policies/agent.js";
import { own as ownRun } from "../acl/policies/agent-run.js";
const log = createLogger("run");

/** Mounted at BASE: the data plane's stream and the runtime's result callback. */
const router = Router();
/** Mounted at BASE/internal behind requireAnyService: services only. */
const internalRouter = Router();

const Id = z.string().trim().min(1).max(200);
const Text = z.string().max(1_000_000);

/** The first problem in a failed parse, as the 400's message. */
const firstIssue = (error: z.ZodError): string => {
  const issue = error.issues[0];
  return issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "invalid request";
};

// The user, run and caller agent come from the caller's own run token (requireAgentRun),
// never the query: this mints a run token for the callee and adds its provider keys to the
// run, so it must be the same user and run as the caller's, and the agent actually running.
// The query's `caller` is accepted only when it names that agent.
const CallableAgentSpecQuery = z.object({ caller: Id, callee: Id });

internalRouter.get("/callable-agent-spec", requireAgentRun, guard({ who: ["run"] }), async (req: Request, res: Response) => {
  try {
    const query = CallableAgentSpecQuery.safeParse(req.query);
    const userId = req.session?.userId;
    const sessionId = req.session?.sessionId;
    if (!query.success || !userId || !sessionId) {
      res.status(400).json({ success: false, error: "caller and callee are required" });
      return;
    }
    const { caller, callee } = query.data;
    if (caller !== req.session?.agentSlug) {
      log.warn(`[run] callable-agent-spec: caller ${caller} is not the run's agent (${req.session?.agentSlug ?? "none"})`);
      res.status(403).json({ success: false, error: "caller must be the agent this run token is for" });
      return;
    }

    const resolvedSpec = await resolveCallableAgentSpecForOrchestratorCall(prisma, {
      callerSlug: caller,
      calleeSlug: callee,
      userId,
    });
    if ("error" in resolvedSpec) {
      res.status(resolvedSpec.status).json({ success: false, error: resolvedSpec.error });
      return;
    }

    // The callee runs inside the caller's run: its provider keys are added to the run's token.
    const providerConfigs = await addRunCredentials(sessionId, resolvedSpec.spec.providerConfigs);
    res.json({
      success: true,
      data: {
        ...resolvedSpec.spec,
        providerConfigs,
        sessionToken: mintSessionToken({
          sessionId,
          userId,
          agentSlug: resolvedSpec.spec.slug,
          ...(resolvedSpec.spec.spacesAppId ? { spacesAppId: resolvedSpec.spec.spacesAppId } : {}),
          orgId: resolvedSpec.callerOrgId,
          callee: true,
          runIssuedAt: req.session?.runIssuedAt,
          ttlSeconds: 6 * 60 * 60,
        }),
      },
    });
  } catch (err) {
    log.error("[run] callable-agent-spec error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

/**
 * A claim ticket for the pod that picked this run up (lib/data-plane.ts). The run comes from
 * the session token; the pod then claims it at the data plane with its own key.
 */
internalRouter.post("/data-plane/ticket", requireAgentRun, guard({ who: ["run"] }), async (req: Request, res: Response) => {
  const sessionId = req.session?.sessionId;
  if (!sessionId) {
    res.status(401).json({ success: false, error: "Run token required" });
    return;
  }
  try {
    if (await runFinished(sessionId, req.session?.runIssuedAt ?? 0)) throw new DataPlaneError(409, "the run has finished");
    res.json({ success: true, data: await claimTicketFor(sessionId) });
  } catch (err) {
    const status = err instanceof DataPlaneError && [404, 409].includes(err.status) ? err.status : 503;
    // Not for good: the runtime asks again once the pod holding the run released it or lost its lease.
    const held = err instanceof DataPlaneError && err.reason === "lease-held";
    log.warn(`[run] data-plane ticket session=${sessionId}: ${errMsg(err)}`);
    res.status(status).json({ success: false, error: status === 409 ? "run is held by another pod or has ended" : "could not issue a claim ticket", ...(held ? { code: "lease-held" } : {}) });
  }
});

const MAX_REPLY_DELTAS = 256;
const ReplyDeltas = z.array(ReplyDelta).max(MAX_REPLY_DELTAS);
/** `end`: the last post of a reply, with no deltas and the parts it never finished. */
const StreamBody = z
  .object({ sessionId: z.string().min(1), runId: z.string().min(1), deltas: ReplyDeltas, end: z.object({ unfinished: ReplyDeltas.default([]) }).optional() })
  .refine((b) => b.end !== undefined || b.deltas.length > 0);

/**
 * The reply's text and thinking, streamed by the data plane as the model writes it
 * (lib/data-plane.ts). Only the data plane may post here. The session and run come from the
 * data plane, and the run must be the session's current one; the progress target is the one
 * claw-auth stored at run start, so the runtime can't point the stream anywhere.
 * Answers after the deltas were forwarded, so the data plane's next batch lands after them.
 */
// Touches no person's rows: the stored progress target (Redis) and the reply stream.
router.post("/data-plane/stream", requireService("xyne-claw-data-plane"), guard({ who: ["service:xyne-claw-data-plane"] }), async (req: Request, res: Response) => {
  const parsed = StreamBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ success: false, error: `sessionId, runId and 1 to ${MAX_REPLY_DELTAS} deltas (or an end) are required` });
    return;
  }
  const { sessionId, runId, deltas, end } = parsed.data;
  const target = await progressTargetFor(sessionId, runId).catch(() => null);
  if (!target) {
    res.status(404).json({ success: false, error: "no live run for this session" });
    return;
  }
  // Spaces' /webhook/progress drops text and thinking deltas (run-bridge.ts).
  if (isSpacesWebhookProgressUrl(target.url)) {
    res.json({ success: true, delivered: true });
    return;
  }
  if (deltas.length > 0) await markReplyStreaming(runId).catch(() => {});
  const delivered = deltas.length > 0 ? await forwardReplyDeltas(target, sessionId, deltas) : true;
  if (end) await endReplyStream(runId, end.unfinished).catch((err) => log.warn(`[run] reply stream end not kept run=${runId}: ${errMsg(err)}`));
  res.json({ success: true, delivered });
});

/**
 * Delegated-run lifecycle. A `call-agent` callee runs in-process inside
 * xyne-claw and never passes through `startRun`, so these give it the same row
 * and transcript a user-invoked run gets, tagged with the caller.
 *
 * A callee is part of the run its token names: its session is `<session>-a2a-<toolCall>`
 * (a nested callee extends that), and its thread is its own `a2a_` conversation.
 */
const isCalleeOf = (session: string, id: string) => id.startsWith(`${session}-a2a-`);

const DelegatedRunStartBody = z.object({
  sessionId: Id,
  agentSlug: Id,
  task: Text.min(1),
  conversationId: Id.startsWith("a2a_"),
  parentSessionId: Id,
  parentAgentSlug: Id.optional(),
  parentToolCallId: Id.optional(),
});

internalRouter.post(
  "/delegated-run/start",
  requireAgentRun,
  guard({ who: ["run"], body: { agentSlug: agentAcl.callee, conversationId: conversation.write }, required: ["agentSlug", "conversationId"] }),
  async (req: Request, res: Response) => {
  try {
    const parsed = DelegatedRunStartBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ success: false, error: firstIssue(parsed.error) });
      return;
    }
    const body = parsed.data;
    const { sessionId, agentSlug, task, conversationId, parentSessionId } = body;
    // The callee runs for the caller's user, inside the caller's run: the ones its run token names.
    const userId = req.session?.userId;
    const runSession = req.session?.sessionId;
    if (!userId || !runSession) {
      res.status(401).json({ success: false, error: "Run token required" });
      return;
    }
    if (!isCalleeOf(runSession, sessionId) || (parentSessionId !== runSession && !isCalleeOf(runSession, parentSessionId))) {
      res.status(403).json({ success: false, error: "not a delegation of this run" });
      return;
    }
    // The org is the running user's, never the caller's claim — a delegated run
    // must land in the same tenant as the human it is ultimately answering.
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
    if (!user?.orgId) {
      res.status(404).json({ success: false, error: "user not found" });
      return;
    }

    // The delegating agent asked the question, so it opens the callee's thread
    // exactly as a human-typed turn would. Chained onto the previous turn so a
    // follow-up extends one linear thread instead of forking it.
    const parentId = await chatMessageRepository
      .latestMessageId(conversationId, agentSlug)
      .catch(() => null);
    await chatMessageRepository.create({
      conversationId,
      agentSlug,
      userId,
      role: "user",
      content: task,
      orgId: user.orgId,
      ...(parentId ? { parentId } : {}),
    });

    await agentRunRepository.start({
      sessionId,
      userId,
      agentSlug,
      orgId: user.orgId,
      triggerSource: "delegation",
      task,
      conversationId,
      parentSessionId,
      ...(body.parentAgentSlug ? { parentAgentSlug: body.parentAgentSlug } : {}),
      ...(body.parentToolCallId ? { parentToolCallId: body.parentToolCallId } : {}),
    });
    res.json({ success: true });
  } catch (err) {
    log.error("[run] delegated-run/start error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

const DelegatedRunFinishBody = z.looseObject({
  sessionId: Id,
  status: z.enum(["completed", "failed", "cancelled"]).default("completed"),
  result: Text.optional(),
  error: Text.optional(),
  provider: Id.optional(),
  model: Id.optional(),
  toolsUsed: z.array(Id).max(1000).optional(),
});

internalRouter.post("/delegated-run/finish", requireAgentRunOrEnded, guard({ who: ["run"] }), async (req: Request, res: Response) => {
  try {
    const parsed = DelegatedRunFinishBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ success: false, error: firstIssue(parsed.error) });
      return;
    }
    const body = parsed.data;
    // Only a callee of the token's own run can be closed.
    const runSession = req.session?.sessionId;
    const run = runSession && isCalleeOf(runSession, body.sessionId) ? await agentRunRepository.findBySessionId(body.sessionId) : null;
    if (!run || run.userId !== req.session?.userId) {
      res.status(404).json({ success: false, error: "run not found" });
      return;
    }
    const status = body.status;
    // Closed already: a copy adds nothing, only an answer after a failure does.
    if (run.status === "completed" || (run.status !== "running" && status !== "completed")) {
      res.json({ success: true });
      return;
    }
    // Close the callee's thread with its answer, linked so the messages endpoint
    // pairs this run's tool invocations to that reply instead of guessing by
    // chronology.
    let chatMessageId: string | undefined;
    if (run.conversationId) {
      const content =
        status === "completed"
          ? (body.result ?? "")
          : status === "cancelled" ? PLATFORM_TEXT.delegationCancelled : PLATFORM_TEXT.delegationFailed;
      const parentId = await chatMessageRepository
        .latestMessageId(run.conversationId, run.agentSlug)
        .catch(() => null);
      const message = await chatMessageRepository.create({
        conversationId: run.conversationId,
        agentSlug: run.agentSlug,
        userId: run.userId,
        role: "assistant",
        content,
        status: status === "completed" ? "completed" : "failed",
        orgId: run.orgId,
        ...(parentId ? { parentId } : {}),
      });
      chatMessageId = message.id;
    }

    await agentRunRepository.finalize(body.sessionId, {
      status,
      ...(body.result !== undefined ? { result: body.result } : {}),
      ...(body.error !== undefined ? { error: body.error } : {}),
      ...(body.provider ? { provider: body.provider } : {}),
      ...(body.model ? { model: body.model } : {}),
      ...(body.toolsUsed ? { toolsUsed: body.toolsUsed } : {}),
      ...clawMetricsFields(body),
      ...(chatMessageId ? { chatMessageId } : {}),
    });
    res.json({ success: true });
  } catch (err) {
    log.error("[run] delegated-run/finish error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

/**
 * Stream one recording that was explicitly attached to this run. Sandboxes
 * have no egress; xyne-claw presents its service assertion + per-run token and relays
 * this response through the Kata file API in bounded chunks.
 */
const RecordingParams = z.object({ sessionId: Id, attachmentId: Id });

internalRouter.get(
  "/run/:sessionId/recordings/:attachmentId",
  requireRuntime,
  requireResultToken((req) => req.params["sessionId"]),
  guard({ who: ["run"], params: { sessionId: session.own } }),
  async (req: Request<{ sessionId: string; attachmentId: string }>, res: Response): Promise<void> => {
    const params = RecordingParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: firstIssue(params.error) });
      return;
    }
    const { sessionId, attachmentId } = params.data;
    const token = verifySessionToken(req.headers["x-session-token"] as string | undefined);
    if (typeof token === "string") {
      res.status(401).json({ success: false, error: `session token ${token}` });
      return;
    }

    const redis = redisService.getConnection();
    const storedRaw = await redis.get(`${RECORDING_REF_PREFIX}${sessionId}`).catch(() => null);
    if (!storedRaw) {
      res.status(404).json({ success: false, error: "No recordings are registered for this run" });
      return;
    }
    let stored: { userId?: string; refs?: RunRecordingRef[] };
    try {
      stored = JSON.parse(storedRaw) as { userId?: string; refs?: RunRecordingRef[] };
    } catch {
      res.status(500).json({ success: false, error: "Recording reference state is invalid" });
      return;
    }
    if (stored.userId !== token.uid) {
      res.status(403).json({ success: false, error: "Recording owner does not match this run" });
      return;
    }
    const ref = stored.refs?.find((candidate) => candidate.attachmentId === attachmentId);
    if (!ref) {
      res.status(404).json({ success: false, error: "Recording was not attached to this run" });
      return;
    }

    // The run's agent (from the session token's app id) acting for the run's
    // user: the agent's 10-minute app token only (nothing stored).
    const agent = token.appid ? await agentRepository.findBySpacesAppId(token.appid).catch(() => null) : null;
    const live = agent
      ? await resolveAgentSpacesAuth({ clawAgentId: agent.id, userId: token.uid, caller: "webhook" })
      : null;
    if (!live) {
      res.status(401).json({ success: false, error: "No Spaces credential is available for this recording" });
      return;
    }

    const downloadFailed = (reason: string) => {
      log.warn(`[recording-stream] session=${sessionId} attachment=${attachmentId} failed: ${reason}`);
      res.status(502).json({ success: false, error: "Failed to download recording from Spaces" });
    };
    let upstream: globalThis.Response;
    try {
      upstream = await internalFetch(`${CONFIG.spacesInternalUrl}/api/attachments/${encodeURIComponent(attachmentId)}/download`, {
        headers: { Authorization: `Bearer ${live.agentToken}`, "x-workspace-id": live.workspaceId },
        signal: AbortSignal.timeout(30 * 60 * 1000),
      }, { stream: true });
    } catch (error) {
      downloadFailed(errMsg(error));
      return;
    }
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel().catch(() => undefined);
      downloadFailed(`HTTP ${upstream.status}`);
      return;
    }

    const declaredLength = Number(upstream.headers.get("content-length") ?? ref.fileSize);
    if (Number.isFinite(declaredLength) && declaredLength > RECORDING_MAX_BYTES) {
      await upstream.body.cancel().catch(() => undefined);
      res.status(413).json({ success: false, error: "Recording exceeds the 1 GB limit" });
      return;
    }
    res.status(200);
    res.setHeader("Content-Type", ref.mimeType);
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(ref.fileName)}`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Recording-Expected-Bytes", String(ref.fileSize));

    let streamedBytes = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        streamedBytes += chunk.length;
        if (streamedBytes > RECORDING_MAX_BYTES) {
          callback(new Error("recording stream exceeded 1 GB"));
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(upstream.body as ReadableStream<Uint8Array>),
        limiter,
        res,
      );
      log.info(`[recording-stream] session=${sessionId} attachment=${attachmentId} bytes=${streamedBytes}`);
    } catch (error) {
      log.warn(`[recording-stream] session=${sessionId} attachment=${attachmentId} interrupted: ${errMsg(error)}`);
      if (!res.headersSent) res.status(502).json({ success: false, error: "Recording stream failed" });
      else res.destroy(error instanceof Error ? error : undefined);
    }
  },
);

// ── POST /internal/run/:sessionId/cancel — Spaces cancels a run as its owner ──
// Spaces (cancelS2SClawRun) signs this as the run's user with a delegation token.

const CancelParams = z.object({ sessionId: Id });

internalRouter.post("/run/:sessionId/cancel", requireAuth, guard({ who: ["user"], params: { sessionId: ownRun } }), async (req: Request<{ sessionId: string }>, res: Response) => {
  const params = CancelParams.safeParse(req.params);
  const p = currentPrincipal();
  if (!params.success || !isPerson(p)) {
    res.status(400).json({ success: false, error: params.success ? "a person is required" : firstIssue(params.error) });
    return;
  }
  // The guard found the run as this person's; the runtime and the data plane are told only then.
  const result = await cancelRun(params.data.sessionId, p.userId, [...p.ids]);
  res.status(result.status).json(result.body);
});

// ── POST /sessions/:id/result — the runtime's result for a run started with no callback ──
// Runs with one report to /webhook/result, which posts to Spaces as the agent's app.

/** The runtime's result. Loose: the metrics fields (clawMetricsFields) pass through. */
const SessionResult = z.looseObject({
  status: z.string().max(40),
  result: Text.optional(),
  error: Text.optional(),
  reasoning: Text.optional(),
  provider: Id.optional(),
  model: Id.optional(),
  toolsUsed: z.array(Id).max(1000).optional(),
  fastMode: z.boolean().optional(),
  attachments: z
    .array(z.object({ fileName: z.string().min(1).max(500), mimeType: z.string().min(1).max(200), data: z.base64() }))
    .max(20)
    .optional(),
});

router.post(
  "/sessions/:id/result",
  requireRuntime,
  requireResultToken((req) => req.params["id"]),
  guard({ who: ["run"], params: { id: session.own } }),
  // The answer is opened from the run the path names.
  (req, _res, next) => {
    if (req.body && typeof req.body === "object") (req.body as Record<string, unknown>)["sessionId"] = req.params["id"];
    next();
  },
  revealAnswerBody,
  async (req: Request<{ id: string }>, res: Response) => {
    const { id } = req.params;
    // Stored as it came; its files are uploaded from the delivered copy, opened (lib/reveal-answer.ts).
    const parsed = SessionResult.omit({ attachments: true }).safeParse(req.body ?? {});
    const delivered = SessionResult.safeParse(res.locals["delivered"] ?? {});
    if (!parsed.success || !delivered.success) {
      res.status(400).json({ success: false, error: firstIssue((parsed.error ?? delivered.error)!) });
      return;
    }
    const payload = parsed.data;

    log.info(`[sessions] ${id}: received result (status=${payload.status})`);

    // Acknowledge xyne-claw immediately (per-run token already verified by
    // requireResultToken middleware).
    res.json({ success: true });

    // Persist assistant message in ChatMessage table (same as /chat callback)
    // so conversations appear in the /conversations history endpoint. The user,
    // conversation and agent are the run's own (the token is bound to this run),
    // never fields of the body.
    const run = await agentRunRepository.findBySessionId(id).catch(() => null);
    const conversationId = run?.conversationId ?? undefined;
    const agentSlug = run?.agentSlug;
    const userId = run?.userId;
    const content = payload.result || (payload.error ? PLATFORM_TEXT.runFailed : "");
    const status = payload.status;
    // Of two copies one is stored.
    if (!(await agentRunRepository.takeResult(id, status === "completed" ? "completed" : "failed").catch(() => true))) {
      log.info(`[sessions] a result of ${id} was already taken; ignoring a repeat`);
      return;
    }
    const reasoning = payload.reasoning || undefined;
    const toolsUsed = payload.toolsUsed;
    const attachments = delivered.data.attachments;

    if (!run) log.warn(`[run/callback] no AgentRun found for session ${id}; skipping ChatMessage persistence`);
    if (run && conversationId && userId) {
      try {
        // Persist any tool-generated attachments (e.g. create-ppt .pptx) into GCS
        // and the ChatAttachment table so the UI can render download cards
        const persistedAttachments: Array<{
          id: string;
          mimeType: string;
          originalFilename: string;
          size: number;
        }> = [];

        if (attachments?.length) {
          for (const att of attachments) {
            try {
              const buffer = Buffer.from(att.data, "base64");
              const now = new Date();
              const year = String(now.getUTCFullYear());
              const month = String(now.getUTCMonth() + 1).padStart(2, "0");
              const safeName = att.fileName.replace(/[^\w.\-]+/g, "_").slice(0, 200);
              const destPath = `chat-attachments/${userId}/${year}/${month}/${Date.now()}-${randomUUID()}-${safeName}`;

              await gcsService.uploadFile(buffer, destPath, att.mimeType);

              const row = await prisma.chatAttachment.create({
                data: {
                  uploaderUserId: userId,
                  orgId: run.orgId,
                  storageProvider: "gcs",
                  url: destPath,
                  originalFilename: att.fileName,
                  mimeType: att.mimeType,
                  size: buffer.length,
                },
              });

              persistedAttachments.push({
                id: row.id,
                mimeType: row.mimeType,
                originalFilename: row.originalFilename,
                size: row.size,
              });
            } catch (attErr) {
              log.error(
                `[sessions] ${id}: failed to persist attachment ${att.fileName}:`,
                errMsg(attErr),
              );
            }
          }
        }

        const assistantMsg = await chatMessageRepository.create({
          conversationId,
          agentSlug: agentSlug || "assistant",
          userId,
          role: "assistant",
          content,
          status: status === "completed" ? "completed" : "failed",
          orgId: run.orgId,
          ...(reasoning ? { reasoning } : {}),
        });

        // Link attachments to the assistant message
        if (persistedAttachments.length) {
          await chatAttachmentRepository.linkToMessage(
            persistedAttachments.map((a) => a.id),
            assistantMsg.id,
            userId,
          );
        }
      } catch (msgErr) {
        log.warn(
          `[sessions] ${id}: failed to persist assistant message:`,
          errMsg(msgErr),
        );
      }

      // Also finalize the AgentRun with tool invocations so they appear in history
      try {
        await agentRunRepository.finalize(id, {
          status: status === "completed" ? "completed" : "failed",
          result: content,
          error: status !== "completed" ? (payload.error ?? null) : null,
          ...(reasoning ? { reasoning } : {}),
          ...(payload.provider ? { provider: payload.provider } : {}),
          ...(payload.model ? { model: payload.model } : {}),
          toolsUsed: toolsUsed ?? [],
          ...clawMetricsFields(payload),
          ...(payload.fastMode !== undefined ? { fastMode: payload.fastMode } : {}),
        });
      } catch (finalizeErr) {
        log.warn(
          `[sessions] ${id}: failed to finalize agent run:`,
          finalizeErr instanceof Error ? finalizeErr.message : finalizeErr,
        );
      }
    }
  },
);

export { router as runRouter, internalRouter as internalRunRouter };
