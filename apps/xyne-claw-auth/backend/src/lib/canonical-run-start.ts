/**
 * The one way a credential-bearing caller starts a run (T-01). In order:
 * normalise the body (run-request-contract.ts, unknown keys 400), resolve the
 * agent visibly for THIS user, check the invocation whitelist and attachment
 * ownership, run the source's own rules, then mint ONE run id and ONE AgentRun
 * row before anything dispatches.
 *
 * Deliberately not here: conversation ownership (start-run.ts is the
 * fail-closed backstop) and the transport — a caller takes `dispatch` and runs
 * it over SSE, plain HTTP, or a local device.
 */

import { randomUUID } from "node:crypto";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { createLogger } from "../logger.js";
import { agentRepository, chatAttachmentRepository } from "../repositories/index.js";
import { beginChatRun, mintChatSessionId, persistChatTurn } from "./chat-run-record.js";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { resolveFastMode } from "./fast-mode.js";
import { agentDefaultSpeed } from "./agent-provider-config.js";
import { designModeTask, designSelectionInstructionFor, openItemsInstructionFor, pageSelectionInstructionFor } from "./ai-screen-request.js";
import { actorForSpacesChat, type VerifiedActor } from "./run-actor.js";
import { CHAT_PASSTHROUGH_FIELDS, normalizeRunRequest, type CanonicalRunRequest } from "./run-request-contract.js";

const log = createLogger("canonical-run-start");

/** Identity, from the verified credential. Never from a body or a header. */
export interface RunStartIdentity {
  userId: string;
  orgId: string;
  workspaceId?: string | undefined;
}

export interface CanonicalRunStart {
  /** The id the AgentRun row was created under; the run's identity everywhere. */
  runId: string;
  conversationId: string;
  /** Set when this path persisted the turn's messages (persistMessages). */
  userMessageId?: string | undefined;
  assistantMessageId?: string | undefined;
  /** The internal dispatch body, identity-free. The caller picks the transport. */
  dispatch: Record<string, unknown>;
  /** Composer speed toggle; the caller threads it into provider resolution
   *  (resolveProvidersSpeed) so a fast turn uses the agent's fast profile. */
  speedOverride?: "standard" | "fast" | undefined;
  actor: VerifiedActor;
  agent: {
    id: string;
    slug: string;
    orgId: string;
    config: unknown;
    delegationTier?: string | null | undefined;
    name?: string | undefined;
    systemPrompt?: string | null | undefined;
    description?: string | null | undefined;
  };
  /** The composer's sandbox selector, validated. The caller picks the transport. */
  sandboxMode?: "local" | "remote" | "container" | undefined;
  /** Hydration extras a local-harness transport needs (ids, design artifact). */
  hydrated?: HydratedRunAttachments | undefined;
}

/**
 * A non-chat source's own rules (e.g. artifact-app's declared-agent,
 * one-in-flight and quota checks), run INSIDE the canonical path. The source
 * hands them over as a check this path CALLS, so they are no longer optional:
 * a source without an authorizer is refused (refuseSource).
 */
export interface RunSourceAuthorization {
  /** The extra rules. Returns a refusal, or undefined to pass. */
  authorize: () => Promise<{ status: number; error: string } | undefined>;
  /** The source's own sealed actor — its grant is what permits extraDispatch. */
  actor: VerifiedActor;
  triggerSource: BeginTriggerSource;
  /** The source owns its conversation id, derived from its own keys. */
  conversationId: string;
  /** Server-built fields this source's dispatch needs; gated by its actor. */
  extraDispatch?: Record<string, unknown> | undefined;
  /** Attribution for the AgentRun row. */
  metadata?: Record<string, unknown> | undefined;
  fastMode?: boolean | undefined;
}

type BeginTriggerSource = NonNullable<Parameters<typeof beginChatRun>[0]["triggerSource"]>;

export type CanonicalRunStartResult =
  | { ok: true; start: CanonicalRunStart }
  | { ok: false; status: number; error: string };

/**
 * Authorize and create a run, up to but not including its dispatch.
 *
 * Returns the ids the uniform T-01 response needs, so a caller never invents
 * its own. Every refusal carries the status the route should answer with.
 */
export async function prepareCanonicalRun(args: {
  body: Record<string, unknown>;
  identity: RunStartIdentity;
  /** Required for any source other than a credential-bearing chat turn. */
  source?: RunSourceAuthorization | undefined;
  /** Persist the turn's ChatMessage rows here (the T-01 contract). OFF for the
   *  legacy routes, which run their own persistence. */
  persistMessages?: boolean | undefined;
  /** An agent row the caller already resolved VIA findBySlugVisibleTo — saves a
   *  query, never skips the visibility check. */
  agent?: { id: string; slug: string; orgId: string; config: unknown } | undefined;
  /** Hydrate dispatch attachments to {fileName, mimeType, data} objects (prior
   *  turns + this turn + the design artifact), as /run/stream did inline. */
  hydrateAttachments?: boolean | undefined;
}): Promise<CanonicalRunStartResult> {
  const normalized = normalizeRunRequest(args.body);
  if (!normalized.ok) return { ok: false, status: normalized.status, error: normalized.error };
  const request = normalized.request;
  const { userId, orgId } = args.identity;

  // 2. The agent must be one this user may SEE. A bare orgId_slug lookup would
  // let a user start a run on an agent that is not shared with them; visibility
  // used to be checked in agent-chat.ts:1406 only, so every other door missed it.
  const agent = args.agent ?? (await agentRepository.findBySlugVisibleTo(request.agent, orgId, userId));
  if (!agent) {
    log.warn(`[canonical-run] agent not visible slug=${request.agent} org=${orgId} user=${userId}`);
    return { ok: false, status: 404, error: "Agent not found" };
  }

  // 3. The owner-configured invocation whitelist. start-run.ts checks this again
  // on the row it resolves itself — two checks, so a mistake in either is not
  // permission.
  if (!isAgentInvocableBy(agent.config as Record<string, unknown> | null, userId)) {
    log.warn(`[canonical-run] invocation denied slug=${request.agent} user=${userId}`);
    return { ok: false, status: 403, error: `agent "${request.agent}" is restricted — you don't have access to it` };
  }

  // 4. Attachments must be the caller's own. Without this a caller could name
  // another user's uploaded file by id and have the agent read it back.
  const attachmentIds = request.input.attachmentIds;
  let ownedAttachmentRows: HydratableAttachmentRow[] = [];
  if (attachmentIds.length > 0) {
    const owned = (await chatAttachmentRepository.findManyByIdsForUser(
      attachmentIds,
      userId,
    )) as HydratableAttachmentRow[];
    ownedAttachmentRows = owned;
    if (owned.length !== attachmentIds.length) {
      const ownedIds = new Set(owned.map((a: { id: string }) => a.id));
      const missing = attachmentIds.filter((id) => !ownedIds.has(id));
      log.warn(`[canonical-run] attachment not owned user=${userId} ids=${missing.join(",")}`);
      return { ok: false, status: 403, error: "One of those attachments is not yours" };
    }
  }

  // 5. Source-specific authorization. A non-chat source MUST supply its rules,
  // and they run here — before any row is written or anything dispatches.
  const sourceRefusal = refuseSource(request, args.source);
  if (sourceRefusal) return { ok: false, ...sourceRefusal };
  if (args.source) {
    const extra = await args.source.authorize();
    if (extra) return { ok: false, ...extra };
  }

  // 6. One id, one row, before any dispatch. A run whose row cannot be written
  // must not run — beginChatRun is awaited for exactly that reason, unlike
  // persistRunStart's fire-and-warn.
  const conversationId = args.source?.conversationId ?? request.conversation.id ?? `chat-${randomUUID()}`;
  const runId = mintChatSessionId();
  try {
    await beginChatRun({
      sessionId: runId,
      userId,
      agentSlug: agent.slug,
      orgId: agent.orgId,
      task: request.input.text,
      conversationId,
      ...(args.source ? { triggerSource: args.source.triggerSource } : {}),
      ...(args.source?.metadata ? { metadata: args.source.metadata } : {}),
      ...(typeof args.source?.fastMode === "boolean" ? { fastMode: args.source.fastMode } : {}),
    });
  } catch (err) {
    log.error(`[canonical-run] could not record the run ${runId}:`, err);
    return { ok: false, status: 503, error: "Could not record this run" };
  }

  // 6b. The turn's messages, when this path owns them. AFTER the run row on
  // purpose: a turn whose run cannot be recorded must not run, and must not
  // leave messages either — so the fatal check comes first and a message
  // failure here fails the already-recorded run.
  let turn: import("./chat-run-record.js").ChatTurnMessages | undefined;
  const persistedInlineRows: Array<{ id: string; fileName: string; mimeType: string }> = [];
  if (args.persistMessages) {
    const opts = request.options;
    try {
      const persisted = await persistChatTurn({
        conversationId,
        agentSlug: agent.slug,
        userId,
        orgId: agent.orgId,
        text: request.input.text,
        attachedContext: opts["attachedContext"],
        branching: {
          isRegenerate: opts["isRegenerate"] === true,
          isEditUserMessage: opts["isEditUserMessage"] === true,
          parentUserMessageId: typeof opts["parentUserMessageId"] === "string" ? opts["parentUserMessageId"] : undefined,
          parentAssistantMessageId:
            typeof opts["parentAssistantMessageId"] === "string" ? opts["parentAssistantMessageId"] : undefined,
          editedUserMessageId: typeof opts["editedUserMessageId"] === "string" ? opts["editedUserMessageId"] : undefined,
        },
      });
      if (!persisted.ok) {
        // An invalid branch is the CALLER'S error (400), but the run row is
        // already written — close it rather than leaving a phantom "running".
        const { failChatRun } = await import("./chat-run-record.js");
        await failChatRun(runId, persisted.error).catch(() => undefined);
        return { ok: false, status: persisted.status, error: persisted.error };
      }
      turn = persisted;
      if (attachmentIds.length > 0 && turn.userMessageId) {
        // Ownership was proven in step 4; this binds the files to the turn.
        // Best-effort, as legacy was (run-stream.ts:1127): hydration already put
        // the CONTENT in the dispatch, so a failed link loses chips, not files.
        await chatAttachmentRepository
          .linkToMessage(attachmentIds, turn.userMessageId, userId)
          .catch((err) => log.warn(`[canonical-run] could not link attachments to the turn:`, err));
      }
      // Inline uploads become durable chatAttachment rows (run-stream.ts:1092) so
      // chips survive reloads and later turns rehydrate them. Best-effort per
      // file; the dispatch still carries the bytes.
      if (request.input.inlineAttachments?.length) {
        const { gcsService } = await import("../services/storageService.js");
        const now = new Date();
        const year = String(now.getUTCFullYear());
        const month = String(now.getUTCMonth() + 1).padStart(2, "0");
        for (const att of request.input.inlineAttachments) {
          try {
            const buffer = Buffer.from(att.data, "base64");
            const safeName = att.fileName.replace(/[^\w.\-]+/g, "_").slice(0, 200);
            const destPath = `chat-attachments/${userId}/${year}/${month}/${Date.now()}-${randomUUID()}-${safeName}`;
            await gcsService.uploadFile(buffer, destPath, att.mimeType);
            const row = await prisma.chatAttachment.create({
              data: {
                uploaderUserId: userId,
                storageProvider: "gcs",
                url: destPath,
                originalFilename: att.fileName,
                mimeType: att.mimeType,
                size: buffer.length,
              },
            });
            persistedInlineRows.push({ id: row.id, fileName: att.fileName, mimeType: att.mimeType });
          } catch (err) {
            log.warn(`[canonical-run] could not persist inline attachment ${att.fileName}:`, err);
          }
        }
        if (persistedInlineRows.length > 0 && turn.userMessageId) {
          await chatAttachmentRepository
            .linkToMessage(persistedInlineRows.map((r) => r.id), turn.userMessageId, userId)
            .catch((err) => log.warn(`[canonical-run] could not link inline attachments:`, err));
        }
      }
      if (turn.userMessageId) {
        // Fire-and-forget (run-stream.ts:992); regenerates never retitle.
        const titleOpts = opts["generateTitle"];
        void import("../services/chatTitleClient.js")
          .then(({ maybeGenerateConversationTitle }) =>
            maybeGenerateConversationTitle({
              conversationId,
              agentSlug: agent.slug,
              userId,
              orgId: agent.orgId,
              ...(titleOpts !== undefined ? { generateTitle: Boolean(titleOpts) } : {}),
            }),
          )
          .catch((err) => log.warn(`[canonical-run] title generation failed:`, err));
      }
    } catch (err) {
      log.error(`[canonical-run] could not persist the turn for ${runId}:`, err);
      const { failChatRun } = await import("./chat-run-record.js");
      await failChatRun(runId, "turn persistence failed").catch(() => undefined);
      return { ok: false, status: 503, error: "Could not record this turn" };
    }
  }

  // 7. The actor. A source brings its own — its grant is narrower than a chat
  // turn's and is what permits the fields it adds below.
  let sealedActor: VerifiedActor;
  if (args.source) {
    sealedActor = args.source.actor;
  } else {
    const actor = actorForSpacesChat({ userId, orgId: agent.orgId, agentSlug: agent.slug });
    if (!actor.ok) return { ok: false, status: actor.status, error: actor.error };
    sealedActor = actor.actor;
  }

  // The AI-screen transforms, via the SAME lib the legacy route calls
  // (ai-screen-request.ts): a design turn becomes /design, and the selection
  // instructions are composed server-side — the raw values never forward.
  const o = request.options;
  const studioTask = designModeTask(o["studioMode"], request.input.text);
  const aiScreenBlocks = [
    designSelectionInstructionFor(o["studioMode"], o["designSelection"]),
    pageSelectionInstructionFor(o["pageSelection"]),
    openItemsInstructionFor(o["openItems"]),
  ].filter(Boolean);

  // The cmd+K surface scalars, server-built into the agentConfig keys claw
  // reads (answer-context.ts, start-run.ts SPACES_* picks, custom-tools config).
  // The boundary builds them, so client agentConfig stays refused.
  const surfaceAgentConfig: Record<string, unknown> = {
    ...(typeof o["answerScope"] === "string" ? { answerScope: o["answerScope"] } : {}),
    ...(o["answerContext"] !== undefined ? { answerContext: o["answerContext"] } : {}),
    ...(typeof o["spacesConversationId"] === "string" ? { SPACES_CONVERSATION_ID: o["spacesConversationId"] } : {}),
    ...(typeof o["canvasId"] === "string" ? { SPACES_CANVAS_ID: o["canvasId"] } : {}),
    ...(typeof o["dataSourceId"] === "string" ? { SPACES_DATA_SOURCE_ID: o["dataSourceId"] } : {}),
    ...(typeof o["draftId"] === "string" ? { SPACES_DASHBOARD_DRAFT_ID: o["draftId"] } : {}),
    ...(typeof o["focusedComponentId"] === "string" ? { SPACES_FOCUSED_COMPONENT_ID: o["focusedComponentId"] } : {}),
    ...(typeof o["extendedAiUrl"] === "string" ? { XYNE_AI_EXTENDED_URL: o["extendedAiUrl"] } : {}),
  };

  const fastMode =
    typeof request.options.fastMode === "boolean"
      ? request.options.fastMode
      : await resolveFastMode(conversationId, agent.slug, agent.config).catch(() => false);

  // Composer speed/thinking overrides, transplanted from run-stream.ts:1426.
  // Fast runs carry the agent's full modelSettings; a standard run with only a
  // thinking override forwards just that field, and the per-message choice wins
  // over the fast profile's own.
  const speedOverride = o["speed"] === "fast" || o["speed"] === "standard" ? o["speed"] : undefined;
  const thinkingOverride = typeof o["thinkingLevel"] === "string" ? o["thinkingLevel"] : undefined;
  const effectiveSpeed = speedOverride ?? agentDefaultSpeed(agent.config);
  const speedAgentConfig: Record<string, unknown> = {};
  if (effectiveSpeed === "fast" || thinkingOverride) {
    const storedConfig = (agent.config as Record<string, unknown> | null) ?? {};
    const storedModelSettings = storedConfig["modelSettings"];
    speedAgentConfig["modelSettings"] = {
      ...(effectiveSpeed === "fast" && storedModelSettings && typeof storedModelSettings === "object" && !Array.isArray(storedModelSettings)
        ? storedModelSettings as Record<string, unknown>
        : {}),
      ...(effectiveSpeed === "fast" ? { speed: "fast" } : {}),
      ...(thinkingOverride ? { thinkingLevel: thinkingOverride } : {}),
    };
    if (effectiveSpeed === "fast") {
      const rawProfile = storedConfig["fastModeProfile"];
      if (rawProfile !== undefined && rawProfile !== null) {
        speedAgentConfig["fastModeProfile"] = thinkingOverride && rawProfile && typeof rawProfile === "object" && !Array.isArray(rawProfile) && (rawProfile as Record<string, unknown>)["modelSettings"]
          ? {
              ...(rawProfile as Record<string, unknown>),
              modelSettings: {
                ...((rawProfile as Record<string, unknown>)["modelSettings"] as Record<string, unknown>),
                thinkingLevel: thinkingOverride,
              },
            }
          : rawProfile;
      }
      log.info(`[canonical-run] fast mode for ${agent.slug} (override=${speedOverride ?? "agent-default"}${thinkingOverride ? `, thinking=${thinkingOverride}` : ""})`);
    }
  }

  // Attachment hydration (run-stream.ts:1148 inline, moved here): the run layer
  // takes content OBJECTS, and per-run workspaces start empty, so each turn
  // re-supplies prior uploads + this turn's files + the design artifact.
  let hydratedAttachments: Array<{ fileName: string; mimeType: string; data: string }> | undefined;
  let hydratedExtras: HydratedRunAttachments | undefined;
  if (args.hydrateAttachments) {
    const hydrated = await hydrateChatRunAttachments({
      conversationId,
      agentSlug: agent.slug,
      userId,
      turnRows: ownedAttachmentRows,
      inline: request.input.inlineAttachments ?? [],
      persistedInline: persistedInlineRows,
      studioMode: o["studioMode"],
      designArtifactAttachmentId: o["designArtifactAttachmentId"],
    });
    if (!hydrated.ok) {
      const { failChatRun } = await import("./chat-run-record.js");
      await failChatRun(runId, hydrated.error).catch(() => undefined);
      return { ok: false, status: hydrated.status, error: hydrated.error };
    }
    hydratedAttachments = hydrated.attachments;
    hydratedExtras = {
      attachments: hydrated.attachments,
      harnessAttachments: hydrated.harnessAttachments,
      designArtifact: hydrated.designArtifact,
    };
  }

  return {
    ok: true,
    start: {
      runId,
      conversationId,
      actor: sealedActor,
      agent: {
        id: agent.id,
        slug: agent.slug,
        orgId: agent.orgId,
        config: agent.config,
        delegationTier: (agent as { delegationTier?: string | null }).delegationTier ?? null,
        name: (agent as { name?: string }).name ?? agent.slug,
        systemPrompt: (agent as { systemPrompt?: string | null }).systemPrompt ?? null,
        description: (agent as { description?: string | null }).description ?? null,
      },
      ...(o["sandboxMode"] === "local" || o["sandboxMode"] === "remote" || o["sandboxMode"] === "container"
        ? { sandboxMode: o["sandboxMode"] }
        : {}),
      ...(hydratedExtras ? { hydrated: hydratedExtras } : {}),
      ...(turn ? { userMessageId: turn.userMessageId, assistantMessageId: turn.assistantMessageId } : {}),
      ...(speedOverride ? { speedOverride } : {}),
      dispatch: {
        ...dispatchBodyFor(request, runId, conversationId, agent.slug),
        ...(studioTask ? { task: studioTask } : {}),
        ...(aiScreenBlocks.length ? { additionalInstructions: aiScreenBlocks.join("\n\n") } : {}),
        ...(hydratedAttachments !== undefined
          ? { attachments: hydratedAttachments.length > 0 ? hydratedAttachments : undefined }
          : {}),
        ...(Object.keys(speedAgentConfig).length || Object.keys(surfaceAgentConfig).length || turn
          ? {
              agentConfig: {
                ...surfaceAgentConfig,
                ...speedAgentConfig,
                // Follow-up generation reads these off the config (run-stream.ts:1406).
                ...(turn
                  ? {
                      followUpConversationHistory: turn.followUpConversationHistory,
                      followUpAgentContext: {
                        name: (agent as { name?: string }).name ?? agent.slug,
                        description: (agent as { description?: string | null }).description ?? null,
                      },
                    }
                  : {}),
              },
            }
          : {}),
        fastMode,
        ...(turn ? persistedTurnDispatch(agent.slug, conversationId, runId, turn.assistantMessageId) : {}),
        ...(turn?.piSessionConversationId ? { piSessionConversationId: turn.piSessionConversationId } : {}),
        ...(turn?.isRegenerate ? { isRegenerate: true } : {}),
        ...(args.source?.extraDispatch ?? {}),
      },
    },
  };
}

/**
 * Source-dependent authorization. An `app` run without its authorizer is
 * refused: artifact-app's declared-agent, one-in-flight and quota rules live in
 * routes/artifact-app-agents.ts, and this door must not offer a way around them.
 */
function refuseSource(
  request: CanonicalRunRequest,
  source: RunSourceAuthorization | undefined,
): { status: number; error: string } | undefined {
  if (request.source.type === "chat" || request.source.type === "api") return undefined;
  // Fail closed. An `app` run reaching this door without its authorizer would
  // skip the declared-agent, in-flight and quota rules entirely, so a caller
  // asking for one over HTTP is refused — only the artifact-app module, which
  // holds those rules, can supply it.
  if (!source) {
    const named = request.source.type === "app" ? "an artifact-app" : `a ${request.source.type}`;
    return { status: 400, error: `${named} run cannot be started from this endpoint` };
  }
  return undefined;
}

/**
 * The dispatch fields a persisted turn needs: agent-chat's internal
 * callback/progress pair (progress feeds the live bus the T-08 stream reads;
 * the callback writes the answer into the placeholder and finalizes the run),
 * plus __persistedByCaller so the run layer doesn't insert a second user row.
 */
function persistedTurnDispatch(
  agentSlug: string,
  conversationId: string,
  runId: string,
  assistantMessageId: string,
): Record<string, unknown> {
  const base = `${CONFIG.internalUrl}/claw/api/v1/internal/agent-chat/${encodeURIComponent(agentSlug)}/chat/${encodeURIComponent(conversationId)}`;
  const query = `callbackId=${runId}&assistantMessageId=${encodeURIComponent(assistantMessageId)}`;
  return {
    callbackUrl: `${base}/callback?${query}`,
    progressUrl: `${base}/progress?${query}`,
    __persistedByCaller: true,
  };
}

/** The internal body. Identity-free: it travels as the boundary's subject. */
function dispatchBodyFor(
  request: CanonicalRunRequest,
  runId: string,
  conversationId: string,
  agentSlug: string,
): Record<string, unknown> {
  const o = request.options;
  return {
    // Honoured because this actor shapes the run, so the row, the dispatch and
    // every later callback key on one id.
    sessionId: runId,
    task: request.input.text,
    agentSlug,
    conversationId,
    ...(request.input.attachmentIds.length > 0 ? { attachments: request.input.attachmentIds } : {}),
    ...(o.context ? { context: o.context } : {}),
    ...(o.mode ? { mode: o.mode } : {}),
    ...(typeof o.fastMode === "boolean" ? { fastMode: o.fastMode } : {}),
    ...(o.compactBeforeRun ? { compactBeforeRun: true } : {}),
    ...(o.idempotencyKey ? { idempotencyKey: o.idempotencyKey } : {}),
    ...(o.provider ? { provider: o.provider } : {}),
    ...(o.providerOrder ? { providerOrder: o.providerOrder } : {}),
    ...(o.providerOverride ? { providerOverride: o.providerOverride } : {}),
    ...(o.projectId ? { projectId: o.projectId } : {}),
    ...(o.projectName ? { projectName: o.projectName } : {}),
    // The rich-chat passthroughs (CHAT_PASSTHROUGH_FIELDS), forwarded exactly
    // as the legacy /run/stream dispatch spelled them — the equivalence suite
    // diffs the two dispatch bodies to keep this honest.
    ...Object.fromEntries(CHAT_PASSTHROUGH_FIELDS.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])),
  };
}

/** The chatAttachment row fields hydration reads. */
interface HydratableAttachmentRow {
  id: string;
  originalFilename: string;
  mimeType: string;
  url: string;
  size: number;
}

/**
 * The legacy /run/stream attachment hydration (:1148-1269) behind the canonical
 * door: prior uploads from GCS (newest kept under the caps, then chronological
 * so a duplicated filename resolves newest), this turn's files, and the Design
 * Studio artifact being revised.
 */
async function hydrateChatRunAttachments(args: {
  conversationId: string;
  agentSlug: string;
  userId: string;
  turnRows: HydratableAttachmentRow[];
  /** Caller-supplied inline files, merged AFTER prior/turn uploads exactly
   *  where the legacy route merged its incoming attachments (:1260-1263). */
  inline: Array<{ fileName: string; mimeType: string; data: string }>;
  /** Rows just written for the inline files: excluded from the prior-turn
   *  query, included in the harness id list (run-stream.ts:1121, :1174). */
  persistedInline: Array<{ id: string; fileName: string; mimeType: string }>;
  studioMode: unknown;
  designArtifactAttachmentId: unknown;
}): Promise<
  | ({ ok: true } & HydratedRunAttachments)
  | { ok: false; status: number; error: string }
> {
  const REHYDRATE_MAX_FILES = 20;
  const REHYDRATE_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
  const REHYDRATE_MAX_PER_FILE_BYTES = 10 * 1024 * 1024;

  const attachments: Array<{ fileName: string; mimeType: string; data: string }> = [];
  /** id + name per hydrated row — a local-harness run fetches files from the
   *  bridge BY ID, so the device needs these alongside the content objects. */
  const harnessAttachments: Array<{ id: string; fileName: string; mimeType: string }> = [];
  // Lazy: the storage client builds itself from CONFIG at import time, and most
  // of this module's callers never hydrate.
  const { gcsService } = await import("../services/storageService.js");
  try {
    const priorRows = await prisma.chatAttachment.findMany({
      where: {
        uploaderUserId: args.userId,
        storageProvider: "gcs",
        chatMessage: { conversationId: args.conversationId, agentSlug: args.agentSlug, role: "user" },
        ...(args.turnRows.length + args.persistedInline.length > 0 && {
          id: { notIn: [...args.turnRows.map((r) => r.id), ...args.persistedInline.map((r) => r.id)] },
        }),
      },
      orderBy: { createdAt: "desc" },
    });
    let accumulatedBytes = 0;
    const kept: typeof priorRows = [];
    for (const row of priorRows) {
      if (row.size > REHYDRATE_MAX_PER_FILE_BYTES) continue;
      if (kept.length >= REHYDRATE_MAX_FILES) continue;
      if (accumulatedBytes + row.size > REHYDRATE_MAX_TOTAL_BYTES) continue;
      kept.push(row);
      accumulatedBytes += row.size;
    }
    kept.reverse();
    for (const row of kept) {
      harnessAttachments.push({ id: row.id, fileName: row.originalFilename, mimeType: row.mimeType });
      try {
        const buf = await gcsService.getFileBuffer(row.url);
        attachments.push({ fileName: row.originalFilename, mimeType: row.mimeType, data: buf.toString("base64") });
      } catch (err) {
        log.warn(`[canonical-run] could not rehydrate prior attachment ${row.id}:`, err);
      }
    }
    if (priorRows.length > kept.length) {
      log.warn(
        `[canonical-run] rehydration capped for ${args.conversationId}: kept=${kept.length} of ${priorRows.length}`,
      );
    }
  } catch (err) {
    log.warn(`[canonical-run] could not query prior attachments for ${args.conversationId}:`, err);
  }

  // This turn's files. Unlike a prior turn's (best-effort history), a file the
  // caller attached to THIS message that cannot be read is a failed request,
  // not a quiet omission.
  for (const row of args.turnRows) {
    harnessAttachments.push({ id: row.id, fileName: row.originalFilename, mimeType: row.mimeType });
    try {
      const buf = await gcsService.getFileBuffer(row.url);
      attachments.push({ fileName: row.originalFilename, mimeType: row.mimeType, data: buf.toString("base64") });
    } catch (err) {
      log.error(`[canonical-run] could not read this turn's attachment ${row.id}:`, err);
      return { ok: false, status: 503, error: "Could not read an attachment on this message" };
    }
  }

  for (const inline of args.inline) {
    attachments.push(inline);
  }
  for (const row of args.persistedInline) {
    harnessAttachments.push(row);
  }

  if (args.studioMode === "design" && typeof args.designArtifactAttachmentId === "string" && args.designArtifactAttachmentId) {
    const [artifact] = (await chatAttachmentRepository.findManyByIdsForUser(
      [args.designArtifactAttachmentId],
      args.userId,
    )) as HydratableAttachmentRow[];
    if (
      !artifact ||
      (!artifact.mimeType.toLowerCase().includes("html") && !artifact.originalFilename.toLowerCase().endsWith(".html"))
    ) {
      return { ok: false, status: 400, error: "Design Studio artifact is unavailable" };
    }
    if (artifact.size > 10 * 1024 * 1024) {
      return { ok: false, status: 400, error: "Design Studio artifact exceeds the 10 MB HTML limit" };
    }
    const designBuf = await gcsService.getFileBuffer(artifact.url);
    const designAttachment = { fileName: artifact.originalFilename, mimeType: "text/html", data: designBuf.toString("base64") };
    if (!attachments.some((a) => a.fileName === designAttachment.fileName)) {
      attachments.push(designAttachment);
    }
    return { ok: true, attachments, harnessAttachments, designArtifact: designAttachment };
  }

  return { ok: true, attachments, harnessAttachments, designArtifact: undefined };
}

/** What hydration hands the transport layer, beyond the dispatch objects. */
export interface HydratedRunAttachments {
  attachments: Array<{ fileName: string; mimeType: string; data: string }>;
  harnessAttachments: Array<{ id: string; fileName: string; mimeType: string }>;
  /** The Design Studio artifact entry, by REFERENCE into `attachments` — the
   *  design-revision-only check is an identity comparison, as legacy's was. */
  designArtifact: { fileName: string; mimeType: string; data: string } | undefined;
}
