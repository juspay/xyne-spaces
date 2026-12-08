/**
 * POST /claw/api/v2/runs — the one door for a caller that carries a CREDENTIAL
 * (session cookie, delegation token, run token). Identity comes from that
 * credential and from nowhere else: no credential 401s, unknown body keys 400,
 * internal `__` flags and identity/privileged fields are refused by name.
 * Everything past the allowlist comes from lib/run-boundary.ts — the same code
 * every surface goes through — so this door cannot drift from the others.
 */

import { Router, type Request, type Response } from "express";
import { prepareCanonicalRun } from "../lib/canonical-run-start.js";
import { withAiScreenPresentationInstructions, withAiScreenPresentationTools } from "../lib/ai-screen-presentation-tools.js";
import { isBoundaryRefusedKey, refuseUnacceptedKeys } from "../lib/run-request-contract.js";
import { failChatTurn } from "../lib/chat-run-record.js";
import { redisService } from "../redis.js";
import { browserRunFromRequest } from "../lib/transit.js";

/** How long a retried turn replays its first answer instead of running again. */
const IDEMPOTENCY_TTL_S = 60 * 60;
import { startBoundedRun } from "../lib/run-boundary.js";
import { authorizeSpacesRun } from "../surfaces/spaces/dispatch.js";
import { dispatchLocalHarnessRun, localHarnessProviderLabel, planLocalHarnessRun } from "../lib/local-harness.js";
import { localHarnessSessionRepository } from "../repositories/localHarnessSessionRepository.js";
import { requestWorkspaceHint } from "../lib/spaces-db.js";
import { resolveSdlcHubContextForUser, resolveSdlcRepositoryForUser } from "../lib/sdlc-repository-context.js";
import { createLogger } from "../logger.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { getRequesterAliases } from "../middleware/pin-user-id-param.js";
import { cancelRun } from "../lib/run-control.js";

const log = createLogger("runs-v2");

const router = Router();

router.post("/", async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;

  // Identity first: a request that names nobody is refused before its shape is
  // considered, so a malformed body from an unauthenticated caller cannot be
  // told apart from a well-formed one.
  const who = verifiedUser(req);
  if (!who?.userId) {
    res.status(401).json({ success: false, error: "this request names no authenticated user" });
    return;
  }
  if (!who.orgId) {
    res.status(403).json({ success: false, error: "the authenticated user has no organization" });
    return;
  }

  // Everything a run-start must check, and the rows it must create, happen in
  // ONE place (lib/canonical-run-start.ts) — normalisation, agent visibility,
  // the invocation whitelist, attachment ownership, source rules, the run id
  // and the AgentRun row. This route owns only its HTTP shape.
  // HTTP idempotency. A client that retries the SAME turn (same key) gets the
  // first attempt's ids back instead of a second run and a duplicated message
  // pair. Redis-backed and fail-open: with Redis down a retry behaves exactly
  // as every request did before this existed.
  const idemKey = typeof body["idempotencyKey"] === "string" && body["idempotencyKey"].trim()
    ? `v2run:idem:${who.userId}:${body["idempotencyKey"].trim()}`
    : undefined;
  if (idemKey) {
    const replay = await redisService.getConnection().get(idemKey).catch(() => null);
    if (replay) {
      try {
        res.status(202).json({ success: true, data: { ...JSON.parse(replay), replayed: true } });
        return;
      } catch {
        /* unreadable stored value — fall through and run normally */
      }
    }
  }

  // Identity and gated fields are refused BEFORE any branch — the app door
  // below must be as unreachable for a body-supplied identity as the chat path
  // is (the identity-rejection test is what caught this ordering).
  const refusedKeys = Object.keys(body).filter(isBoundaryRefusedKey);
  if (refusedKeys.length > 0) {
    const identity = refusedKeys.filter((k) =>
      ["userId", "userName", "userEmail", "orgId", "workspaceId", "spacesUserId", "senderId"].includes(k),
    );
    const error = identity.length > 0
      ? `identity is taken from your credential, not the request: remove ${identity.sort().join(", ")}`
      : `these fields are not accepted on this endpoint: ${refusedKeys.sort().join(", ")}`;
    res.status(400).json({ success: false, error });
    return;
  }

  // The unknown-key rule applies on EVERY branch — an app request with a typo'd
  // field is told so, exactly like a chat one. (normalizeRunRequest repeats
  // this for the chat path; the check is idempotent.)
  const unaccepted = refuseUnacceptedKeys(body);
  if (unaccepted) {
    res.status(unaccepted.status).json({ success: false, error: unaccepted.error });
    return;
  }

  // An artifact-app run goes through the app flow's OWN door — the same
  // function the legacy route delegates to — so the declared-agent list,
  // one-in-flight and quota rules run exactly as they always have. The app and
  // key come from `source`; identity comes from the credential above, never the
  // body. The answer keeps the app payload (the dashboard cancels by app-run
  // row id), wrapped in the uniform envelope.
  const src = body["source"];
  const srcType = src && typeof src === "object" && !Array.isArray(src) ? (src as Record<string, unknown>)["type"] : undefined;
  if (srcType === "app") {
    const srcObj = src as Record<string, unknown>;
    const input = body["input"];
    const text = input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)["text"]
      : body["task"];
    const { startArtifactAppRun } = await import("./artifact-app-agents.js");
    const answer = await startArtifactAppRun({
      requesterId: who.userId,
      orgId: who.orgId,
      workspaceHint: typeof req.headers["x-spaces-workspace-id"] === "string" ? req.headers["x-spaces-workspace-id"] : undefined,
      body: {
        ...(typeof srcObj["appId"] === "string" ? { appId: srcObj["appId"] } : {}),
        ...(typeof srcObj["attachmentId"] === "string" ? { attachmentId: srcObj["attachmentId"] } : {}),
        ...(typeof srcObj["key"] === "string" ? { key: srcObj["key"] } : {}),
        prompt: typeof text === "string" ? text : "",
        ...(typeof body["agent"] === "string" ? { agentSlug: body["agent"] } : typeof body["agentSlug"] === "string" ? { agentSlug: body["agentSlug"] } : {}),
      },
    });
    res.status(answer.status).json(answer.payload);
    return;
  }

  // Delegated-service-only fields: extendedAiUrl feeds a tool-config URL
  // (SSRF-shaped) and additionalInstructions is surface-composed prompt text.
  // Narrower than legacy (which took both from any authenticated caller).
  for (const delegatedOnly of ["extendedAiUrl", "additionalInstructions"] as const) {
    if ((req.body as Record<string, unknown>)[delegatedOnly] !== undefined && who.via !== "delegation") {
      res.status(403).json({
        success: false,
        error: `${delegatedOnly} is accepted only from a delegated service caller`,
      });
      return;
    }
  }

  const prepared = await prepareCanonicalRun({
    body,
    identity: { userId: who.userId, orgId: who.orgId },
    // The T-01 contract: this door owns the turn's messages. The dispatch then
    // carries agent-chat's internal callback pair, so the result lands in the
    // assistant placeholder and finalize links AgentRun.chatMessageId.
    persistMessages: true,
    // The run layer takes attachment OBJECTS, so this door hydrates ids to
    // content, as /run/stream did inline.
    hydrateAttachments: true,
  });
  if (!prepared.ok) {
    log.warn(`[runs-v2] refused: ${prepared.error}`);
    res.status(prepared.status).json({ success: false, error: prepared.error });
    return;
  }
  const { runId, conversationId, actor, dispatch, userMessageId, assistantMessageId, speedOverride } = prepared.start;

  // Captured before the primer: a harness envelope carries the design blocks
  // but not the primer — the harness has no presentation cards (run-stream.ts:1645).
  const preprimerInstructionBlocks =
    typeof dispatch["additionalInstructions"] === "string" ? [dispatch["additionalInstructions"]] : [];
  // Legacy order (run-stream.ts:1530): client text, then the primer, then the
  // design/page/open-items blocks.
  const clientInstructions =
    typeof (req.body as Record<string, unknown>)["additionalInstructions"] === "string"
      ? ((req.body as Record<string, unknown>)["additionalInstructions"] as string)
      : undefined;

  // The AI screen's surface defaults (presentation primer + widened card tools),
  // applied at THIS door as the legacy route did (:1391, :1524) and NOT in
  // prepareCanonicalRun — agent-chat must not gain cards its surface never had.
  dispatch["additionalInstructions"] = [
    withAiScreenPresentationInstructions(clientInstructions),
    typeof dispatch["additionalInstructions"] === "string" ? dispatch["additionalInstructions"] : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  // SDLC context, resolved with the caller's own cookie — never from the body
  // (run-stream.ts:746; body-supplied sdlc keys were the ones it stripped).
  const researchCtx = dispatch["researchContext"];
  const sdlcResolution = await resolveSdlcRepositoryForUser(
    who.userId,
    researchCtx && typeof researchCtx === "object" && !Array.isArray(researchCtx)
      ? (researchCtx as { type?: unknown; id?: unknown })
      : undefined,
    conversationId,
    requestWorkspaceHint(req),
    { cookie: req.headers.cookie },
  );
  if (!sdlcResolution.ok) {
    await failChatTurn(runId, assistantMessageId, sdlcResolution.error).catch(() => undefined);
    res.status(sdlcResolution.status).json({ success: false, error: sdlcResolution.error });
    return;
  }
  const sdlcContext =
    sdlcResolution.repository?.agentContext ??
    (typeof dispatch["channelId"] === "string"
      ? await resolveSdlcHubContextForUser(
          who.userId,
          dispatch["channelId"],
          conversationId,
          requestWorkspaceHint(req),
          undefined,
          undefined,
          { cookie: req.headers.cookie },
        )
      : undefined);
  if (sdlcContext) {
    dispatch["agentConfig"] = {
      ...((dispatch["agentConfig"] as Record<string, unknown> | undefined) ?? {}),
      sdlcContext,
    };
  }

  const widenedConfig = withAiScreenPresentationTools(
    (dispatch["agentConfig"] as Record<string, unknown> | undefined) ?? {},
    (prepared.start.agent.config as Record<string, unknown> | null)?.["tools"],
    prepared.start.agent.delegationTier,
  );
  if (Object.keys(widenedConfig).length > 0) dispatch["agentConfig"] = widenedConfig;

  // The browser's transit key and device signature, when this turn came from a
  // tab that wants its reply encrypted for itself (lib/transit.ts). Read from
  // HEADERS, never the body, and forwarded UNCHANGED — the run layer verifies
  // the device signature itself; the boundary neither interprets nor
  // revalidates it. A caller without the headers simply runs without transit,
  // exactly as the legacy routes behave.
  const browser = browserRunFromRequest(req);

  // Transport selection — the same decision the legacy route made inline
  // (run-stream.ts:1465-1818): desktop harness when a device should own the
  // run, the server otherwise. The plan also splits local-folder items off
  // attachedContext, which must never reach the server dispatch.
  const plan = await planLocalHarnessRun({
    userId: who.userId,
    orgId: who.orgId,
    conversationId,
    agentSlug: prepared.start.agent.slug,
    agentConfig: prepared.start.agent.config,
    task: String(dispatch["task"] ?? ""),
    sandboxMode: prepared.start.sandboxMode,
    attachedContext: dispatch["attachedContext"],
    providerOverride: dispatch["providerOverride"],
    instructionBlocks: [clientInstructions ?? "", ...preprimerInstructionBlocks],
    requestCookie: typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
    workspaceHint: requestWorkspaceHint(req),
    requesterAliases: [...new Set([who.userId, ...getRequesterAliases(req)].filter(Boolean))],
    hydrated: prepared.start.hydrated,
  });
  if (plan.forwardedAttachedContext !== undefined) {
    dispatch["attachedContext"] = plan.forwardedAttachedContext;
  } else {
    delete dispatch["attachedContext"];
  }

  if (plan.kind === "workspace-unavailable") {
    // A folder conversation runs only on the desktop; a server fallback would
    // answer about the wrong thing, so the turn fails in place.
    await failChatTurn(runId, assistantMessageId, plan.message).catch(() => undefined);
    res.status(409).json({ success: false, error: plan.message });
    return;
  }

  if (plan.kind === "harness") {
    // Authorized without dispatching: this transport hands the run to the device.
    const authorized = authorizeSpacesRun({
      actor,
      subject: { userId: who.userId, orgId: who.orgId },
      body: dispatch,
    });
    if (!authorized.ok) {
      await failChatTurn(runId, assistantMessageId, authorized.error).catch(() => undefined);
      res.status(authorized.status).json({ success: false, error: authorized.error });
      return;
    }
    if (dispatch["compactBeforeRun"]) {
      await localHarnessSessionRepository.clearForConversation(conversationId).catch(() => 0);
    }
    try {
      await dispatchLocalHarnessRun({
        target: plan.target,
        sessionId: runId,
        userId: who.userId,
        orgId: who.orgId,
        conversationId,
        agentSlug: prepared.start.agent.slug,
        agentName: prepared.start.agent.name ?? prepared.start.agent.slug,
        systemPrompt: prepared.start.agent.systemPrompt ?? "",
        model: plan.model,
        task: String(dispatch["task"] ?? ""),
        context: plan.context,
        ...(plan.localSandbox ? { localSandbox: plan.localSandbox } : {}),
        ...(plan.attachments.length ? { attachments: plan.attachments } : {}),
        progressUrl: String(dispatch["progressUrl"]),
        callbackUrl: String(dispatch["callbackUrl"]),
        // The fallback replays THIS dispatch through runFor, identity re-derived.
        serverFallbackBody: dispatch,
        ...(browser.transitKey || browser.deviceSignature ? { serverFallbackBrowser: browser } : {}),
        ...(plan.workspace ? { workspace: plan.workspace, noServerFallback: true } : {}),
        continuation: {
          agentSlug: prepared.start.agent.slug,
          excludeMessageIds: [userMessageId, assistantMessageId].filter((id): id is string => Boolean(id)),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`[runs-v2] local-harness dispatch failed for ${runId}: ${msg}`);
      await failChatTurn(runId, assistantMessageId, "Could not reach your device").catch(() => undefined);
      res.status(502).json({ success: false, error: "Could not reach your device" });
      return;
    }
    const data = {
      runId,
      conversationId,
      userMessageId,
      assistantMessageId,
      status: "running",
      origin: {
        kind: "local-harness",
        provider: plan.target.provider,
        harnessName: localHarnessProviderLabel(plan.target.provider),
      },
    };
    if (idemKey) {
      await redisService
        .getConnection()
        .set(idemKey, JSON.stringify(data), "EX", IDEMPOTENCY_TTL_S, "NX")
        .catch(() => undefined);
    }
    res.status(202).json({ success: true, data });
    return;
  }

  const started = await startBoundedRun({
    actor,
    // The subject IS the authenticated user. Taken from the same verified pair
    // the actor was sealed from, so the boundary's self-check compares two
    // values with one origin rather than trusting a second source.
    subject: { userId: who.userId, orgId: who.orgId },
    body: dispatch,
    ...(browser.transitKey || browser.deviceSignature ? { browser } : {}),
    // Provider parity with the legacy chat routes: they resolve the PERSONAL
    // provider ladder for the signed-in user (run-stream.ts:892-936); without
    // this the run layer falls back to agent-only resolution and a flipped
    // client would run on different credentials than it did yesterday.
    resolveProvidersForSubject: true,
    ...(speedOverride ? { resolveProvidersSpeed: speedOverride } : {}),
  });

  if (!started.ok) {
    // Both halves: the run row AND the placeholder, or the turn spins forever.
    await failChatTurn(runId, assistantMessageId, started.error).catch(() => undefined);
    res.status(started.status).json({ success: false, error: started.error });
    return;
  }

  // The uniform T-01 answer. 202, because the run is accepted rather than
  // finished: output arrives on GET /conversations/:id/events (T-08), final
  // state from the run read.
  const data = {
    runId,
    conversationId,
    userMessageId,
    assistantMessageId,
    status: started.queued ? "queued" : "running",
    ...(typeof started.queuePosition === "number" ? { queuePosition: started.queuePosition } : {}),
  };
  if (idemKey) {
    // NX: a racing duplicate keeps the FIRST stored answer.
    await redisService
      .getConnection()
      .set(idemKey, JSON.stringify(data), "EX", IDEMPOTENCY_TTL_S, "NX")
      .catch(() => undefined);
  }
  res.status(202).json({ success: true, data });
});

/**
 * T-02 — the one user-facing cancel.
 *
 * `POST /claw/api/v2/runs/:runId/cancel`. Ownership, the uniform 404 and the
 * ordering (prove first, then tell the runtime) all live in
 * lib/run-control.ts's cancelRun, which every other cancel caller already goes
 * through, so this route is the HTTP shape and nothing else.
 */
router.post("/:runId/cancel", async (req: Request<{ runId: string }>, res: Response) => {
  const who = verifiedUser(req);
  if (!who?.userId) {
    res.status(401).json({ success: false, error: "this request names no authenticated user" });
    return;
  }
  const runId = req.params.runId?.trim();
  if (!runId) {
    res.status(400).json({ success: false, error: "runId is required" });
    return;
  }
  // Identity from the credential, plus the aliases it may act as. Never a body
  // field: the body-user fallback is what made the old cancel forgeable.
  const result = await cancelRun(runId, who.userId, [who.userId, ...getRequesterAliases(req)]);
  res.status(result.status).json(result.body);
});

export { router as runsV2Router };
