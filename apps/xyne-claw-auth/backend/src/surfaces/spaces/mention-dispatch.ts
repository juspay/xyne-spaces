/**
 * The Spaces webhook's implementation: what happens to a mention, a DM, an
 * automation trigger, and the mid-run message queue behind them.
 *
 * Moved verbatim out of routes/webhook.ts (XYNE-67486 pure-move split). The
 * ROUTES stay there — this module owns only the handlers, which is what makes
 * them reachable from a test. handleWebhook and handleAutomationWebhook call
 * drainNextQueued and each other, so they live together: that mutual recursion
 * is intra-module here rather than an import cycle between modules.
 *
 * Exactly two lines differ from their originals: handleWebhook and
 * clearSpacesAgentProgress gained `export`, because the router still calls them.
 */

import { CONFIG } from "../../config.js";
import { unregisteredUserTemplate } from "../../constants.js";
import { prisma } from "../../db.js";
import { AGENT_RUN_USER, agentRunConversationId } from "../../lib/agent-owned-run.js";
import { resolveAgentProviderConfigs } from "../../lib/agent-provider-config.js";
import { admitAutomationRun, agentRunQueueKey, enqueueAutomationRun, isWriteAutomationAgent, releaseAutomationRun, setAutomationRunDispatcher } from "../../lib/agent-run-queue.js";
import { keepApprovalRetry } from "../../lib/approval-retry.js";
import { claimAutomationStep } from "../../lib/automation-step-dedup.js";
import { automationRunAllowsSandboxWrite, automationRunIsHeadlessBulk } from "../../lib/automation-write-policy.js";
import { claimOrQueue } from "../../lib/conversation-gate.js";
import type { RunDispatchResult } from "../../lib/dispatch-run.js";
import { errMsg } from "../../lib/errors.js";
import { resolveFastMode } from "../../lib/fast-mode.js";
import { goalRunPayloadForPersist } from "../../lib/goal-run-payload.js";
import { USE_EPHEMERAL_PROGRESS } from "../../lib/goal-phase.js";
import { htmlToPlainText } from "../../lib/html-to-text.js";
import { dispatchLocalHarnessRun, pinnedModelForProvider, resolveLocalHarnessTarget } from "../../lib/local-harness.js";
import { attachSlotSession, clearQueue, dequeueMessage, enqueueMessage, queueDepth, refreshSlot, releaseSlot, tryAcquireSlot } from "../../lib/message-queue.js";
import type { QueuedMessage } from "../../lib/message-queue.js";
import { systemNote } from "../../lib/notice-format.js";
import { listConversationPrBindings, prBindingsContextBlock } from "../../lib/pr-binding-context.js";
import { resolveProvidersForDispatch } from "../../lib/provider-resolution.js";
import { postDroppedNotice, publishQueueNotice, queueEventFor, queueNoticeTargetFor, refreshQueueNotice } from "../../lib/queue-notice.js";
import { toResolvedAgent } from "../../lib/resolved-agent.js";
import type { ResolvedAgent } from "../../lib/resolved-agent.js";
import { actorForAutomation, actorForQueueDrain, actorForQueueReplay, isVerifiedActor } from "../../lib/run-actor.js";
import { normalizeQueuedRunPayload, queuedRunPayloadForPersist } from "../../lib/queued-run-payload.js";
import { runAttachmentRefsEnabled, uploadRunAttachment } from "../../lib/run-attachment-store.js";
import { cancelRun, runFor } from "../../lib/run-control.js";
import { callerService } from "../../lib/service-assertion.js";
import { AUTOMATION_RUN_DEDUP_TTL, automationRunDedupKey, getSessionByConv, resolveSessionContext, setSession } from "../../lib/session-context.js";
import type { SessionContext } from "../../lib/session-context.js";
import { mintSessionToken } from "../../lib/session-tokens.js";
import { botBearer, botUserIdFor, spacesBotUrl } from "../../lib/spaces-bot.js";
import type { BotRef } from "../../lib/spaces-bot.js";
import { getWorkspaceIdForUser } from "../../lib/spaces-db.js";
import type { SpacesEvent } from "../../lib/spaces-delegation.js";
import { postGeneratedMarkdownFile } from "../../lib/spaces-generated-file.js";
import { RUN_APPROVAL_REQUIRED, startRun } from "../../lib/start-run.js";
import { dispatchSpacesRun } from "./dispatch.js";
import { stripIdentityFields } from "./schema.js";
import type { StartRunResult } from "../../lib/start-run.js";
import { stripLeadingAgentMention } from "../../lib/strip-agent-mention.js";
import { decryptSurfaceSecret, encryptSurfaceSecret } from "../../lib/surface-resolver.js";
import { BrowserRun } from "../../lib/transit.js";
import { acquireTwinSlot, releaseTwinSlot, renameTwinSlot } from "../../lib/twin-limiter.js";
import { safePathSegment } from "../../lib/url-path.js";
import { ensureUserExists, orgIdForSpacesUser, resolveClawUserIdForSpacesIdentity } from "../../lib/users-jit.js";
import { handleWebhookCommands } from "../../lib/webhook-commands/index.js";
import type { PendingGoalStart } from "../../lib/webhook-commands/index.js";
import { toRootAttachmentRefs } from "../../lib/workflow-handoff.js";
import { createLogger, createTraceId } from "../../logger.js";
import { internalFetch, safeFetch } from "../../lib/safe-fetch.js";
import { cancelRunRecovery, registerRunRecovery } from "../../queue/run-recovery-worker.js";
import type { RecoverySessionContext } from "../../queue/run-recovery-worker.js";
import { redisService } from "../../redis.js";
import { agentRepository, agentRunRepository, userRepository } from "../../repositories/index.js";
import { persistGoalStart } from "../../services/goalRelooper.js";
import { finalizeOrphanedRun } from "../../services/orphan-run-finalizer.js";
import { twinGateAllowsDispatch } from "../../services/twinMentionIntake.js";
import type { ExternalResultCallbackConfig } from "../../surfaces/external-api/delivery.js";
import { emitAgentProgressDone, emitAgentProgressWorking } from "../../surfaces/spaces/agent-progress.js";
import { emitAgentWorkingSignal } from "../../surfaces/spaces/client.js";
import { postAgentMessage } from "../../surfaces/spaces/post-message.js";
import { resolveAgentSpacesAuth, resolveUserSpacesAuth } from "../../surfaces/spaces/user-auth.js";
import type { Request, Response } from "express";
import { IMMEDIATE_TASK_COMMAND_RE, RECORD_SKILL_COMMAND_RE, SDLC_AGENT_SLUG, isAgentInvocableBy, isSupportedInboundAttachment, isVideoAttachment, videoFileExtension } from "xyne-claw-shared";
import { clog, fetchConversationHistory, threadAwarenessContext } from "../../routes/webhook-shared.js";
import type { WebhookAttachment, WebhookEvent } from "../../routes/webhook-shared.js";

/** Inbound attachment downloads are buffered; files routinely outgrow safeFetch's 10 MB default. */
const ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;

export async function handleWebhook(req: Request, res: Response): Promise<void> {
  const traceId = createTraceId();
  const log = createLogger("webhook", traceId);
  const event = req.body as WebhookEvent;
  const { eventType, payload } = event;

  if (!["USER_MENTIONED", "APP_MENTIONED", "DIRECT_MESSAGE"].includes(eventType)) {
    res.json({ success: true });
    return;
  }

  let agent: ResolvedAgent | null = null;

  const { agentSlug: agentSlugFromUrl, spacesAppId: spacesAppIdFromUrl } = req.params as { agentSlug?: string; spacesAppId?: string };
  const mentionedUserIds = payload.mentionedUserIds ?? [];
  // USER_MENTIONED is rejected below on every route but digital-twin, so this
  // only holds there. Per-user opt-in + workspaceId resolution happen AFTER the
  // ack in the twin dispatch loop, once per mentioned user, so multi-user
  // mentions each fire their own twin run. Digital Twin is still OFF by default
  // — the loop enforces digitalTwinEnabled per user (the prod-OOM guard)
  // before dispatching anything.
  const runAsTwin = eventType === "USER_MENTIONED" && mentionedUserIds.length > 0;

  const principalAgentRow = res.locals?.["clawAgentRow"] as Awaited<ReturnType<typeof agentRepository.findBySpacesAppId>> | undefined;
  // Verified event from POST /app/:appId: its workspace scopes the
  // agent's on-behalf-of Spaces token for this run.
  const spacesEventWorkspaceId = (res.locals?.["spacesEvent"] as SpacesEvent | undefined)?.workspaceId;
  if (principalAgentRow) {
    // Event for a Claw agent app (POST /app/:appId, verified there).
    if (eventType === "USER_MENTIONED" && principalAgentRow.slug !== "digital-twin") {
      res.json({ success: true });
      return;
    }
    agent = await toResolvedAgent(principalAgentRow, spacesEventWorkspaceId);
  } else if (spacesAppIdFromUrl) {
    const agentRow = await agentRepository.findBySpacesAppId(spacesAppIdFromUrl);
    if (!agentRow) {
      log.warn(`Webhook app route miss for spacesAppId=${spacesAppIdFromUrl}`);
      res.status(404).json({ success: false, error: "Agent not found" });
      return;
    }
    if (eventType === "USER_MENTIONED" && agentRow.slug !== "digital-twin") {
      log.info(`Ignoring USER_MENTIONED on app/${spacesAppIdFromUrl} (${agentRow.slug}) — Twin handles this exclusively via digital-twin`);
      res.json({ success: true });
      return;
    }
    agent = await toResolvedAgent(agentRow, payload.workspaceId);
  } else if (agentSlugFromUrl) {
    const legacyMatches = await prisma.agent.findMany({
      where: { slug: agentSlugFromUrl },
      take: 2,
    });
    if (legacyMatches.length > 1) {
      log.error(`[webhook] legacy slug route ambiguous after org-scoped slug flip agentSlug=${agentSlugFromUrl}; returning 404`);
      res.status(404).json({ success: false, error: "Agent not found" });
      return;
    }
    const agentRow = legacyMatches[0] ?? null;
    // JIT-mirrors the mentioning user (ensureUserExists inside) — the return
    // value is unused but the side effect must run before the mention gate's
    // early return below.
    await orgIdForSpacesUser(
      payload.userId,
      "webhook",
      agentRow?.orgId ?? undefined,
      agentRow && payload.workspaceId ? { clawAgentId: agentRow.id, workspaceId: payload.workspaceId } : undefined,
    );

    // USER_MENTIONED is **digital-twin-only**. Spaces fans the mention to
    // every agent installed in the channel; we accept it on exactly ONE
    // webhook (digital-twin) and reject on all others. This means:
    //   - The mentioned user MUST have the Digital Twin Spaces App
    //     installed in their workspace for the Twin flow to work.
    //   - Assistant, doctor-agent etc. are explicitly NOT
    //     entry points for the Twin — they're conversation agents only.
    //   - The DM with approve/decline buttons always arrives from the
    //     Digital Twin bot (because we authenticate using digital-twin's
    //     bot — the agent loaded for this webhook).
    //
    // Rationale (2026-05-23): user observed that mentions were arriving
    // via Assistant's bot, posting approve-DMs from Assistant rather than
    // from Digital Twin. The earlier "any agent can be entry" design had
    // the right intent but the credential-swap fallback masked the wrong
    // bot identity. Clean fix: route is the source of truth. Whichever
    // webhook URL Spaces delivers to determines the bot — and we only
    // allow `/webhook/digital-twin` for this event.
    if (eventType === "USER_MENTIONED" && agentSlugFromUrl !== "digital-twin") {
      log.info(`Ignoring USER_MENTIONED on /${agentSlugFromUrl} — Twin handles this exclusively via /webhook/digital-twin`);
      res.json({ success: true });
      return;
    }

    if (agentRow) agent = await toResolvedAgent(agentRow, payload.workspaceId);
  }

  if (!agent) {
    log.error(
      `[webhook] agent unresolved route=${spacesAppIdFromUrl ? `app/${spacesAppIdFromUrl}` : agentSlugFromUrl ? `/${agentSlugFromUrl}` : "(bare)"} eventType=${eventType} workspace=${spacesEventWorkspaceId ?? payload.workspaceId ?? "?"} (unknown agent, or not added to this Spaces workspace) — refusing to dispatch as the default agent`,
    );
    res.status(404).json({ success: false, error: "Agent not resolved" });
    return;
  }

  // Verify the sender has an account in claw-auth — JIT-mirror from Spaces
  // first so a user who's never opened the dashboard still goes through.
  let senderClawUserId = await resolveClawUserIdForSpacesIdentity(payload.userId).catch(() => undefined);
  let senderUser = senderClawUserId ? await userRepository.findById(senderClawUserId) : null;
  if (!senderUser) {
    const eventWorkspaceId = spacesEventWorkspaceId ?? payload.workspaceId;
    await ensureUserExists(
      payload.userId,
      "webhook",
      agent.orgId ?? undefined,
      eventWorkspaceId ? { clawAgentId: agent.id, workspaceId: eventWorkspaceId } : undefined,
    ).catch(() => {});
    senderClawUserId = await resolveClawUserIdForSpacesIdentity(payload.userId).catch(() => undefined);
    senderUser = senderClawUserId ? await userRepository.findById(senderClawUserId) : null;
  }
  if (!senderUser) {
    if (eventType === "DIRECT_MESSAGE") {
      log.info(`Sender ${payload.userId} not registered — sending setup template`);
      res.json({ success: true });
      postAgentMessage(
        { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
        {
          channelId: payload.channelId,
          conversationId: payload.conversationId,
          markdownText: unregisteredUserTemplate(CONFIG.spacesAppUrl),
          metadata: { contentFormat: "markdown" },
        }
      ).catch((err) => {
        log.error("Failed to send unregistered-user template", {
          error: errMsg(err),
        });
      });
    } else {
      log.info(`Ignoring ${eventType} — sender ${payload.userId} not registered in claw-auth`);
      res.json({ success: true });
    }
    return;
  }

  if (!agent.orgId) {
    log.error(`Agent ${agent.slug} has no orgId; refusing webhook dispatch`);
    res.status(422).json({ success: false, error: "Agent misconfigured (no organization)" });
    return;
  }

  // Keep the raw sender id only for Spaces API/DB reads. Everything owned by
  // Claw (runs, credentials, sessions, authorization) uses this canonical id.
  const spacesSenderId = payload.userId;
  const clawSenderId = senderUser.id;

  log.info(`${eventType} from user ${payload.userId} → agent ${agent.slug}`);

  // Acknowledge immediately
  res.json({ success: true });

  const userText = payload.cleanContent?.trim();
  if (!userText) return;
  // Task commands must reach claw verbatim at byte zero, so strip only THIS
  // agent's leading mention (a generic @-strip would eat user prose) and keep
  // these messages out of the auto-goal/plan transforms below. The command
  // set lives in xyne-claw-shared (task-command-names.ts), shared with claw's
  // TASK_COMMANDS registry.
  const taskCommandText = stripLeadingAgentMention(userText, [agent.name, agent.slug]);
  const immediateTaskCommand = IMMEDIATE_TASK_COMMAND_RE.test(taskCommandText);
  const recordSkillCommand = RECORD_SKILL_COMMAND_RE.test(taskCommandText);

  // ── Config flags. autoGoal wraps every non-slash message as `/goal <text>`;
  //   planMode starts non-twin thread mentions in propose-plan-await-approval
  //   mode. A failed config load leaves both off.
  let autoGoalEnabled = false;
  let planModeEnabled = false;
  try {
    const cfgRow = await agentRepository.findBySlug(agent.slug, agent.orgId ?? undefined);
    autoGoalEnabled = ((cfgRow?.config ?? {}) as Record<string, unknown>)["autoGoal"] === true;
    planModeEnabled = ((cfgRow?.config ?? {}) as Record<string, unknown>)["planMode"] === true;
  } catch (err) {
    log.warn("autoGoal config lookup failed — treating as off", {
      error: errMsg(err),
    });
  }
  const commandAgent = agent;
  const commandOutcome = await handleWebhookCommands({
    agent: commandAgent,
    payload: {
      conversationId: payload.conversationId,
      channelId: payload.channelId,
      // Commands act on Claw-owned rows (experiment runs, /clear-session's
      // pod sandbox key): those are keyed by the canonical Claw id. The raw
      // Spaces id would silently miss all of them.
      userId: clawSenderId,
    },
    log,
    userText,
    taskCommandText,
    immediateTaskCommand,
    autoGoalEnabled,
    isTwin: runAsTwin,
    reply: async (markdownText, failureLabel) => {
      await postAgentMessage(
        { spacesAppUserId: commandAgent.spacesAppUserId, bot: commandAgent.bot },
        {
          channelId: payload.channelId,
          conversationId: payload.conversationId,
          markdownText,
          metadata: { contentFormat: "markdown" },
        }
      ).catch((err) => {
        log.warn(failureLabel, { error: errMsg(err) });
      });
    },
    attach: async (file) => {
      await postGeneratedMarkdownFile({
        channelId: payload.channelId,
        conversationId: payload.conversationId,
        userId: commandAgent.spacesAppUserId,
        bot: commandAgent.bot,
        filename: file.fileName,
        markdown: file.content,
        mimeType: file.mimeType,
        summary: file.summary,
      });
    },
    reconcileStoppedRuns,
  });
  if (commandOutcome.kind === "handled") return;

  const { compactBeforeRun, explicitQueueOnly } = commandOutcome;
  const pendingGoalStart: PendingGoalStart | null = commandOutcome.pendingGoalStart;
  let task = commandOutcome.task;


  // For USER_MENTIONED: run as the mentioned user (their tools, their twin).
  //
  // FAIL CLOSED on an unresolved mention. This used to fall back to the raw
  // Spaces id, which is not a Claw user — the run then acted as an id nothing
  // owns, and that id was persisted into the queue and the run row as though it
  // were one. A mention we cannot resolve is a mention we cannot run.
  const allMentionedIds = (payload as { mentionedUserIds?: string[] }).mentionedUserIds ?? [];
  let targetUserId = clawSenderId;
  if (eventType === "USER_MENTIONED" && allMentionedIds.length > 0) {
    const mentionedSpacesId = allMentionedIds[0]!;
    const resolvedMentioned = await resolveClawUserIdForSpacesIdentity(
      mentionedSpacesId,
      payload.workspaceId,
    ).catch(() => undefined);
    if (!resolvedMentioned) {
      log.warn(
        `[webhook] refusing USER_MENTIONED: no Claw identity for Spaces user ${mentionedSpacesId} in workspace ${payload.workspaceId ?? ""}`,
      );
      // The request was acknowledged above, so silence here would read as the
      // agent ignoring the mention. Say so where it was asked.
      if (payload.conversationId) {
        void postAgentMessage(
          { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
          {
            channelId: payload.channelId,
            conversationId: payload.conversationId,
            markdownText: systemNote(
              "That person is not set up in Claw yet, so I can't run as them. Ask them to open Xyne AI once, then mention them again.",
            ),
            metadata: { contentFormat: "markdown" },
          },
        ).catch(() => {});
      }
      return;
    }
    targetUserId = resolvedMentioned;
  }

  // Twin dispatch uses the agent selected by the /webhook/digital-twin route.
  const runAgentSlug = agent.slug;
  if (runAsTwin) {
    log.info(`USER_MENTIONED Twin dispatch — running ${agent.slug} (webhook /${agentSlugFromUrl})`);
  }

  // Mid-run message-queue slot ownership token for this dispatch. Declared at
  // function scope so both the try body (acquire) and the catch (dispatch-error
  // drain) can release owner-checked. null until/unless we acquire the slot.
  let slotToken: string | null = null;

  // Claim the conversation slot before slow provider/history/attachment setup.
  // Ack-only commands must not reserve a run slot.
  if (eventType !== "USER_MENTIONED" && payload.conversationId && task) {
    const gate = await claimOrQueue({
      message: {
        eventId: payload.messageId ?? traceId,
        conversationId: payload.conversationId,
        channelId: payload.channelId,
        ...(payload.channelName ? { channelName: payload.channelName } : {}),
        userId: targetUserId,
        ...(payload.senderName ? { senderName: payload.senderName } : {}),
        agentSlug: runAgentSlug,
        orgId: agent.orgId,
        task,
        eventType,
      },
      explicitQueueOnly,
    });
    if (gate.kind === "queued") {
      await publishQueueNotice(
        {
          conversationId: payload.conversationId,
          agentSlug: runAgentSlug,
          channelId: payload.channelId,
          orgId: agent.orgId,
          spacesAppUserId: agent.spacesAppUserId,
          bot: agent.bot,
        },
        queueEventFor(gate.enq, gate.interrupted),
      );
      return;
    }
    slotToken = gate.slotToken;
  }

  try {
    const history = await fetchConversationHistory(payload.conversationId, agent.bot, agent.spacesAppUserId);
    const prBindingsBlock = payload.conversationId
      ? prBindingsContextBlock(
          await listConversationPrBindings(payload.conversationId).catch((err: unknown) => {
            log.warn("Failed to load PR bindings for run context", { error: errMsg(err) });
            return [];
          }),
          runAgentSlug,
        )
      : "";
    const agentRow = await agentRepository.findBySlugWithRelations(agent.slug, agent.orgId ?? undefined);
    const agentSkills = agentRow?.skills?.map((s) => ({
      name: s.skill.name,
      content: s.skill.content,
      ...(s.skill.files && s.skill.files.length > 0
        ? {
            files: s.skill.files.map((f) => ({
              relativePath: f.relativePath,
              content: f.content,
              ...(f.contentType ? { contentType: f.contentType } : {}),
            })),
          }
        : {}),
    }));


    const dispatchRunForTarget = async (
      targetUserId: string,
      twinWorkspaceId: string | undefined,
    ): Promise<void> => {

    const {
      resolvedParentProvider,
      runtimeProviderOrder,
      providerConfigs,
      subagentProviderMode,
      rawPersonalProvider,
    } = await resolveProvidersForDispatch({
      targetUserId,
      agent,
      agentRow,
      conversationId: payload.conversationId,
      log,
    });

    // The run's agent acting for the sender (on-behalf-of token, primed from
    // demand via its app token (spaces-agent-client.ts). null → no Spaces auth.
    const userSpacesAuth = await resolveUserSpacesAuth(payload.userId, "webhook", {
      clawAgentId: agent.id,
      workspaceId: spacesEventWorkspaceId ?? payload.workspaceId ?? null,
    });
    const userSpacesToken = userSpacesAuth?.agentToken;
    const userSpacesWorkspaceId = userSpacesAuth?.workspaceId;
    // Twin runs carry the mentioned user's resolved workspace; it wins over the sender's.
    const effectiveWorkspaceId = twinWorkspaceId || userSpacesWorkspaceId;

    const inboundAttachments: Array<{
      fileName: string;
      mimeType: string;
      data?: string;
      gcsRef?: string;
      sizeBytes?: number;
    }> = [];
    const refAttachments = runAttachmentRefsEnabled();
    const attachmentScopeId = payload.conversationId || payload.channelId || "unscoped";
    // Large /record-skill videos travel as authenticated references. The
    // internal /run proxy binds these to its newly minted session; xyne-claw
    // later streams the bytes through claw-auth into the sandbox in bounded
    // chunks. Never base64 a screen recording into the 50 MB JSON body.
    const inboundRecordingRefs: Array<{
      attachmentId: string;
      fileName: string;
      mimeType: string;
      fileSize: number;
    }> = [];
    const skippedRecordingNames: string[] = [];
    const failedAttachmentNames: string[] = [];
    const isAllowedAttachment = (att: WebhookAttachment): boolean =>
      isSupportedInboundAttachment(att.fileName ?? "", att.mimeType);
    if (payload.attachments?.length) {
      for (const att of payload.attachments) {
        if (!isAllowedAttachment(att)) {
          log.warn(
            `Skipping attachment ${att.attachmentId} (${att.fileName}, ${att.mimeType}) — not in the inbound attachment allow-list. Update INBOUND_ATTACHMENT_FAMILIES in xyne-claw-shared/src/attachment-types.ts.`,
          );
          continue;
        }
        const videoExt = videoFileExtension(att.fileName);
        const isVideoRecording = isVideoAttachment(att.fileName, att.mimeType);
        if (recordSkillCommand && isVideoRecording) {
            const notifyRecordingDropped = (reason: string) => {
            log.warn(`Skipping /record-skill recording ${att.attachmentId} (${att.fileName}) — ${reason}`);
            if (!payload.conversationId) return;
            void postAgentMessage(
              { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
              {
                channelId: payload.channelId,
                conversationId: payload.conversationId,
                markdownText: systemNote(`Recording **${att.fileName ?? att.attachmentId}** was skipped: ${reason}. The run will continue without it.`),
                metadata: { contentFormat: "markdown" },
              }
            ).catch(() => {});
          };
          const fileSize = Number(att.fileSize);
          if (!Number.isFinite(fileSize) || fileSize <= 0) {
            notifyRecordingDropped("its size was not reported by the upload — please re-upload it");
            continue;
          }
          if (fileSize > 1024 * 1024 * 1024) {
            notifyRecordingDropped("it exceeds the 1 GB recording limit");
            continue;
          }
          if (inboundRecordingRefs.length >= 4) {
            notifyRecordingDropped("at most 4 recordings are analyzed per run");
            continue;
          }
          const normalizedMime = att.mimeType?.toLowerCase().startsWith("video/")
            ? att.mimeType
            : `video/${videoExt ?? "mp4"}`;
          const safeFileName = (att.fileName ?? `recording-${att.attachmentId}`)
            .replace(/[/\\]/g, "_")
            .slice(0, 255);
          inboundRecordingRefs.push({
            attachmentId: att.attachmentId,
            fileName: safeFileName,
            mimeType: normalizedMime,
            fileSize,
          });
          log.info(
            `Deferred /record-skill recording ${att.attachmentId} (${safeFileName}, ${fileSize} bytes, ${normalizedMime}) to sandbox stream`,
          );
          continue;
        }
        if (isVideoRecording) {
          skippedRecordingNames.push(att.fileName ?? att.attachmentId);
          log.info(`Skipping video recording ${att.attachmentId} (${att.fileName}) — recording processing disabled for non-/record-skill runs`);
          continue;
        }
        log.info(
          `Attachment ${att.attachmentId}: fileUrl=${att.fileUrl ? `"${att.fileUrl.slice(0, 120)}"` : "(empty)"} hasAgentToken=${!!userSpacesToken}`,
        );

        const safeAttachmentId = safePathSegment(att.attachmentId);
        const sources: Array<{ label: string; url: string; headers?: Record<string, string>; external?: boolean }> = [];
        if (att.fileUrl && /^https?:\/\//i.test(att.fileUrl)) {
          sources.push({ label: "fileUrl", url: att.fileUrl, external: true });
        }
        if (userSpacesToken && safeAttachmentId) {
          sources.push({
            label: "user-token",
            url: `${CONFIG.spacesInternalUrl}/api/attachments/${safeAttachmentId}/download`,
            headers: {
              Authorization: `Bearer ${userSpacesToken}`,
              ...(userSpacesWorkspaceId ? { "x-workspace-id": userSpacesWorkspaceId } : {}),
            },
          });
        }
        // The agent's app token works only on the app route (the user route reads only a
        // user's session cookie); Spaces checks the app's files:read permission and that its
        // bot can see the attachment's conversation.
        if (safeAttachmentId) {
          // The agent's bot (bot API, files:read). Skipped when the agent can't post here.
          const botToken = await botBearer(agent.bot).catch(() => "");
          if (botToken) {
            sources.push({
              label: "bot-route",
              url: spacesBotUrl(`/files/download/${safeAttachmentId}`),
              headers: { Authorization: `Bearer ${botToken}` },
            });
          }
        }

        const failures: string[] = [];
        let downloaded = false;
        for (const src of sources) {
          try {
            // A fileUrl the message carried is public-only; the Spaces download routes are config origins.
            const dlRes = await (src.external ? safeFetch : internalFetch)(src.url, {
              signal: AbortSignal.timeout(CONFIG.attachmentDownloadTimeoutMs),
              ...(src.headers ? { headers: src.headers } : {}),
            }, { maxResponseBytes: ATTACHMENT_MAX_BYTES });
            if (dlRes.ok) {
              const buffer = Buffer.from(await dlRes.arrayBuffer());
              const uploaded = refAttachments
                ? await uploadRunAttachment(
                    attachmentScopeId,
                    att.attachmentId,
                    buffer,
                    att.mimeType,
                  )
                : null;
              if (uploaded) {
                inboundAttachments.push({
                  fileName: att.fileName,
                  mimeType: att.mimeType,
                  gcsRef: uploaded.gcsRef,
                  sizeBytes: uploaded.sizeBytes,
                });
              } else {
                inboundAttachments.push({
                  fileName: att.fileName,
                  mimeType: att.mimeType,
                  data: buffer.toString("base64"),
                });
              }
              log.info(
                `Downloaded attachment ${att.attachmentId} (${att.fileName}, ${att.mimeType}, ${buffer.length} bytes) via ${src.label}`,
              );
              downloaded = true;
              break;
            }
            const body = await dlRes.text().catch(() => "");
            failures.push(`${src.label}: HTTP ${dlRes.status} ${body.slice(0, 120)}`);
          } catch (err) {
            failures.push(`${src.label}: ${errMsg(err)}`);
          }
        }
        if (!downloaded) {
          failedAttachmentNames.push(att.fileName ?? att.attachmentId);
          log.warn(
            `Failed to download attachment ${att.attachmentId} (${att.fileName}); tried ${sources.length} source(s): ${failures.join(" | ")}`,
          );
        }
      }
    }
    if (skippedRecordingNames.length > 0) {
      task = `${task}\n\n[${skippedRecordingNames.length} video recording(s) attached (${skippedRecordingNames.join(", ")}) were not processed due to compute constraints — tell the user if the recording content matters for their request.]`;
    }
    if (failedAttachmentNames.length > 0) {
      task = `${task}\n\n[${failedAttachmentNames.length} attachment(s) (${failedAttachmentNames.join(", ")}) could not be downloaded — tell the user their content is missing from this run.]`;
    }

    const fastModeEnabled = await resolveFastMode(payload.conversationId, runAgentSlug, agentRow?.config);

    // (The global twin concurrency limiter — the fleet-wide LiteLLM cap — is
    // acquired further down, AFTER the new per-user FIFO gate, so a queued
    // follow-up tag never burns a fleet-wide slot. See globalTwinSlotToken.)

    const twinMentionNote =
      runAsTwin
        ? `## You were @mentioned\nYou were @mentioned by **${payload.senderName ?? "someone"}**${payload.channelName ? ` in **#${payload.channelName}**` : ""}. Their message is the Query below — decide how you'd respond to them, there.`
        : "";
    const threadAwarenessBlock = history ? threadAwarenessContext(history) : "";
    // No provider-card note: the card is no longer predicted before the run.
    // Pre-announcing one the server had inferred is what made agents reply
    // "acknowledging the AI provider card" to questions that never asked for it.
    // suggest-providers decides during the run, and its tool result tells the
    // agent exactly what will render.
    const dispatchContext = [twinMentionNote, threadAwarenessBlock, prBindingsBlock]
      .filter(Boolean)
      .join("\n\n");

    // Email auto-draft forward target — suppresses placeholder+DM (see /webhook/result).
    const resultForwardUrl =
      ((payload as { metadata?: Record<string, unknown> }).metadata?.["resultForwardUrl"] as string | undefined) || undefined;

    // Plan mode: interactive non-twin mentions only (twin never plans).
    const planModeSpread = planModeEnabled && !immediateTaskCommand && eventType !== "USER_MENTIONED" ? { mode: "plan" as const } : {};

    // Built once pre-dispatch so a queued twin tag can replay it verbatim on drain.
    const dispatchPayload = {
      userId: targetUserId,
      task,
      conversationId: payload.conversationId,
      agentSlug: runAgentSlug,
      orgId: agent.orgId,
      eventType,
      traceId,
      callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
      progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
      channelId: payload.channelId,
      ...(payload.senderName ? { senderName: payload.senderName } : {}),
      ...(payload.channelName ? { channelName: payload.channelName } : {}),
      ...(payload.projectId ? { projectId: payload.projectId } : {}),
      ...(payload.projectName ? { projectName: payload.projectName } : {}),
      ...(dispatchContext ? { context: dispatchContext } : {}),
      ...(agentSkills && agentSkills.length > 0 ? { skills: agentSkills } : {}),
      ...(resolvedParentProvider ? { provider: resolvedParentProvider } : {}),
      ...(runtimeProviderOrder.length > 1 ? { providerOrder: runtimeProviderOrder } : {}),
      subagentProviderMode,
      ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
      ...(pendingGoalStart?.providerOverride ? { providerOverride: pendingGoalStart.providerOverride } : {}),
      ...(inboundAttachments.length > 0 ? { attachments: inboundAttachments } : {}),
      ...(inboundRecordingRefs.length > 0 ? { recordingRefs: inboundRecordingRefs } : {}),
      ...(agentRow?.config ? { agentConfig: agentRow.config as Record<string, unknown> } : {}),
      fastMode: fastModeEnabled,
      ...(compactBeforeRun ? { compactBeforeRun: true } : {}),
      ...planModeSpread,
    };

    const rootAttachmentRefs = toRootAttachmentRefs(payload.attachments);
    // progressMessageId is assigned post-placeholder below; everything else is final here.
    const sessionContext: SessionContext = {
      mentionedUserId: eventType === "USER_MENTIONED" ? targetUserId : agent.spacesAppUserId,
      // Spaces-facing payloads (openDm / twin draft / post-as-user) need the RAW
      // workspace-scoped ids — see SessionContext.mentionedSpacesUserId.
      ...(eventType === "USER_MENTIONED" && allMentionedIds[0]
        ? { mentionedSpacesUserId: allMentionedIds[0] }
        : {}),
      senderSpacesUserId: spacesSenderId,
      targetUserId,
      senderId: clawSenderId,
      senderName: payload.senderName ?? spacesSenderId,
      channelId: payload.channelId,
      channelName: payload.channelName ?? payload.channelId,
      conversationId: payload.conversationId,
      ...(payload.messageId ? { sourceMessageId: payload.messageId } : {}),
      task,
      agentId: agent.id,
      agentOrgId: agent.orgId,
      agentSlug: agent.slug,
      agentName: agent.name,
      responseMode: eventType === "USER_MENTIONED" ? "approval" as const : "conversation" as const,
      bot: agent.bot,
      spacesAppId: agent.spacesAppId,
      spacesAppUserId: agent.spacesAppUserId,
      traceId,
      rootAgentSlug: agent.slug,
      triggerSource: "spaces",
      ...(rootAttachmentRefs.length > 0 ? { rootAttachments: rootAttachmentRefs } : {}),
      ...(resolvedParentProvider ? { provider: resolvedParentProvider } : {}),
      ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
      ...(resultForwardUrl ? { resultForwardUrl } : {}),
      ...planModeSpread,
    };

    // Per-user twin FIFO: same-owner tags serialize; queued tags replay the
    // prebuilt payload on drain. MUST precede the global limiter.
    const twinUserScope = runAsTwin ? targetUserId : undefined;
    let twinConvSlotToken: string | null = null;
    if (runAsTwin && payload.conversationId && task) {
      twinConvSlotToken = await tryAcquireSlot(payload.conversationId, runAgentSlug, twinUserScope);
      if (!twinConvSlotToken) {
        const queuedMsg: QueuedMessage = {
          eventId: payload.messageId ?? traceId,
          conversationId: payload.conversationId,
          channelId: payload.channelId,
          ...(payload.channelName ? { channelName: payload.channelName } : {}),
          userId: targetUserId,
          ...(payload.senderName ? { senderName: payload.senderName } : {}),
          agentSlug: runAgentSlug,
          ...(agent.orgId ? { orgId: agent.orgId } : {}),
          ...(twinWorkspaceId ? { workspaceId: twinWorkspaceId } : {}),
          task,
          eventType,
          ...(twinUserScope ? { twinUserScopeId: twinUserScope } : {}),
          responseMode: "approval" as const,
          // Only what a drain may replay is persisted (lib/queued-run-payload.ts),
          // which leaves out two things on purpose. Identity: the queue row's
          // own top-level userId/orgId above are the authority, and a replayed
          // blob must not carry a second, editable copy of who the run acts as.
          // And the resolved providerConfigs, so no decrypted credential is
          // written to Redis. Filtered here rather than in the builder because
          // the LIVE dispatch below still reads both from this body.
          dispatchPayload: queuedRunPayloadForPersist(dispatchPayload as unknown as Record<string, unknown>),
          sessionContext: sessionContext as unknown as Record<string, unknown>,
          ts: Date.now(),
        };
        const enq = await enqueueMessage(queuedMsg);
        log.info(`[twin-queue] conv ${payload.conversationId} owner ${twinUserScope} busy — queued eventId=${queuedMsg.eventId} enqueued=${enq.enqueued} pos=${enq.position} deduped=${enq.deduped} full=${enq.full}`);
        return;
      }
    }

    // Fleet-wide twin cap; re-keyed to the sessionId below, freed by /webhook/result.
    let globalTwinSlotToken: string | null = null;
    // Free the fleet slot (if held) and drain the per-user one so a follow-up
    // tag isn't wedged.
    const releaseTwinSlots = async (): Promise<void> => {
      if (globalTwinSlotToken !== null) void releaseTwinSlot(globalTwinSlotToken);
      if (twinConvSlotToken !== null && payload.conversationId) {
        await drainNextQueued(payload.conversationId, runAgentSlug, twinConvSlotToken, twinUserScope).catch(() => {});
      }
    };
    if (runAsTwin) {
      globalTwinSlotToken = await acquireTwinSlot();
      if (globalTwinSlotToken === null) {
        log.warn(`Twin dispatch dropped for ${targetUserId} — concurrency queue never drained`);
        await releaseTwinSlots();
        return;
      }
    }

    // Local-harness routing: only mention-driven runs are eligible. If the user
    // has an online authenticated local device for a preferred provider, the run
    // is dispatched there; otherwise we fall through to the server run below.
    const localHarnessEligible = eventType === "USER_MENTIONED" || eventType === "APP_MENTIONED";
    const rawAgentOrder = (agentRow?.config as Record<string, unknown> | null)?.["providerOrder"];
    const localTarget = localHarnessEligible
      ? await resolveLocalHarnessTarget({
          userId: targetUserId,
          orgId: agent.orgId,
          providerOrder: Array.isArray(rawAgentOrder)
            ? rawAgentOrder.filter((p): p is string => typeof p === "string")
            : [],
          personalProvider: rawPersonalProvider,
        }).catch((err: unknown) => {
          log.warn("Local-harness resolution failed — using server run", {
            error: err instanceof Error ? err.message : String(err),
          });
          return undefined;
        })
      : undefined;

    // The sender's device signature for this run, when they tagged the agent from the Spaces
    // dashboard (Spaces claw/runApproval.ts); the data plane checks it is for this run's user
    // and conversation. A twin run is for someone else, so it never carries the sender's.
    const approval = runAsTwin
      ? undefined
      : BrowserRun.safeParse({ deviceSignature: (payload as { clawRunApproval?: unknown }).clawRunApproval }).data;

    let body: RunDispatchResult;
    try {
      if (localTarget) {
        const dispatched = await dispatchLocalHarnessRun({
          target: localTarget,
          userId: targetUserId,
          orgId: agent.orgId,
          conversationId: payload.conversationId,
          agentSlug: runAgentSlug,
          agentName: agentRow?.name ?? agent.slug,
          systemPrompt: agentRow?.systemPrompt ?? "",
          model: pinnedModelForProvider(agentRow?.config, localTarget.provider),
          task,
          context: dispatchContext || null,
          progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
          callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
          serverFallbackBody: dispatchPayload as unknown as Record<string, unknown>,
          continuation: { agentSlug: runAgentSlug },
        });
        body = { success: true, sessionId: dispatched.sessionId, status: 200 };
      } else {
        // The actor the ingress sealed from the event token, re-checked here
        // rather than trusted from locals. Absent on an unattributed event, and
        // absent for every caller that is not POST /app/:appId — both
        // keep LEAST_PRIVILEGE, which is what this path had before.
        //
        // It must also BE this run's actor. This closure runs once per dispatch
        // TARGET, and USER_MENTIONED fans out to the mentioned users rather than
        // the sender, so the sealed actor describes only the dispatch whose target
        // is its own user. A mismatch gets NO actor — not a second identity lookup
        // and not a freshly minted one: a twin never authorised anything, so there
        // is no evidence to mint from and least privilege is the answer.
        const spacesActor = res.locals["spacesActor"];
        const actorIsForThisRun = isVerifiedActor(spacesActor) && spacesActor.userId === targetUserId;
        // Eligible for the shared boundary when the actor is BOTH this run's user
        // and this run's org — the two halves of its S1 self-check. Both are
        // already true on the sender path (the ingress sealed the actor from the
        // same agent row `agent` came from), but they are checked here rather
        // than assumed, so a divergence keeps today's path instead of 403-ing a
        // mention. The twin path has no actor and stays below, unchanged.
        // `!runAsTwin` keeps EVERY twin dispatch on the path it has today, even
        // the one case that would qualify (a sender who mentioned themself, where
        // the actor is genuinely this run's user). Migrating the twin fan-out is
        // a separate decision, so it is excluded by name rather than by accident.
        const boundaryEligible =
          !runAsTwin && actorIsForThisRun && isVerifiedActor(spacesActor) && spacesActor.orgId === agent.orgId;
        const started = boundaryEligible
          ? await dispatchSpacesRun({
              actor: spacesActor,
              // Identity as an argument. Both values are the ones the body used
              // to carry; the boundary strips them from the body and supplies
              // them from here.
              subject: { userId: targetUserId, orgId: agent.orgId },
              body: stripIdentityFields(dispatchPayload as unknown as Record<string, unknown>),
              ...(approval?.deviceSignature ? { browser: approval } : {}),
            })
          : await startRun(
              {
                body: dispatchPayload as unknown as Record<string, unknown>,
                isInternalRun: true,
                wantsSse: false,
                ...(approval?.deviceSignature ? { browser: approval } : {}),
                ...(actorIsForThisRun ? { actor: spacesActor } : {}),
              },
            );
        body = started.ok
          ? {
              success: true,
              sessionId: started.sessionId,
              status: 200,
              ...(started.queued ? { queued: true } : {}),
              ...(typeof started.queuePosition === "number" ? { queuePosition: started.queuePosition } : {}),
            }
          : { success: false, error: started.error, status: started.status };
      }
    } catch (err) {
      await releaseTwinSlots();
      throw err;
    }

    if (globalTwinSlotToken !== null) {
      if (body.success && body.sessionId) {
        void renameTwinSlot(globalTwinSlotToken, body.sessionId);
      } else {
        void releaseTwinSlot(globalTwinSlotToken);
      }
    }

    if (body.success && body.sessionId) {
      // Progress signal to the dashboard. Two paths, switched by flag:
      //   USE_EPHEMERAL_PROGRESS=true  → POST /chat/agentProgress (requires Spaces XYNE-12145)
      //   USE_EPHEMERAL_PROGRESS=false → POST /chat/postMessage for a "Working on it..."
      //                                  placeholder; we capture messageId and edit it later.
      // USER_MENTIONED (twin) skips this entirely, so progressMessageId stays
      // undefined on the twin path. `resultForwardUrl` was resolved pre-dispatch.
      let progressMessageId: string | undefined;
      if (eventType !== "USER_MENTIONED" && !resultForwardUrl) {
        const initialProgressLabel = body.queued
          ? body.queuePosition && body.queuePosition > 0
            ? `Queued — about ${body.queuePosition} ahead of this one`
            : "Queued — waiting for a runner"
          : "Working on it...";
        try {
          if (USE_EPHEMERAL_PROGRESS) {
            await emitAgentProgressWorking({
              sessionId: body.sessionId,
              conversationId: payload.conversationId,
              channelId: payload.channelId,
              agentSlug: agent.slug,
              agentName: agent.name,
              spacesAppUserId: agent.spacesAppUserId,
              bot: agent.bot,
            }, initialProgressLabel);
          } else {
            const placeholderRes = await postAgentMessage(
              { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
              {
                channelId: payload.channelId,
                conversationId: payload.conversationId,
                markdownText: `${initialProgressLabel}`,
                metadata: { contentFormat: "markdown" },
              }
            );
            progressMessageId = placeholderRes?.messageId;
            log.info(`Posted progress placeholder, messageId=${progressMessageId}`);
          }
        } catch (err) {
          log.warn("Failed to publish initial agent progress signal", { error: errMsg(err) });
        }
      }

      // Fold the (conversation-mode-only) placeholder id into the pre-built
      // sessionContext before persisting. On the twin path this is a no-op.
      if (progressMessageId) sessionContext.progressMessageId = progressMessageId;
      // Kept for a retry of this run (scheduleCapacityRetryIfNeeded): a server-side restart has
      // no browser to sign again.
      if (approval?.deviceSignature) sessionContext.runApproval = approval.deviceSignature;

      await setSession(body.sessionId, sessionContext);

      // /goal turn-0 persistence: same dispatchPayload is replayed by the
      // relooper for each subsequent turn (task is overwritten with the
      // relooper template each loop).
      if (pendingGoalStart) {
        await persistGoalStart({
          conversationId: payload.conversationId,
          channelId: payload.channelId ?? null,
          ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
          userId: targetUserId,
          agentSlug: agent.slug,
          orgId: agent.orgId,
          condition: pendingGoalStart.condition,
          // dispatchPayload is JSON-safe by construction (strings / arrays /
          // plain objects only); the cast satisfies Prisma's InputJsonValue
          // brand which doesn't accept Record<string, unknown> directly.
          // Allowlisted, not cloned wholesale. The live dispatch keeps its
          // resolved providerConfigs; the stored row must never hold them —
          // that is how decrypted keys reached Postgres with no TTL.
          runPayload: goalRunPayloadForPersist(
            dispatchPayload as unknown as Record<string, unknown>,
          ) as Parameters<typeof persistGoalStart>[0]["runPayload"],
        }).catch((err) => {
          log.warn("Failed to persist /goal start — loop will not auto-continue", { error: errMsg(err) });
        });
      }

      // AgentRun + user ChatMessage writes are owned by the /run handler this
      // webhook just called (routes/run.ts:351-373). Doing them again here
      // would race the /run insert and fail the unique constraint on
      // AgentRun.sessionId for every webhook hit — historical bug, ~216/day
      // in prod logs before this dedupe. Leave it to /run.

      log.info(`Forwarded to xyne-claw, sessionId=${body.sessionId}`);
    } else if (runAsTwin && payload.conversationId) {
      // Twin runtime produced no run — drain this owner's per-user queue so a
      // follow-up tag isn't wedged behind a phantom slot.
      await drainNextQueued(payload.conversationId, runAgentSlug, twinConvSlotToken, twinUserScope).catch(() => {});
    } else if (eventType !== "USER_MENTIONED" && payload.conversationId) {
      // Runtime rejected the dispatch — drain any queued follow-up (or release
      // the slot) so the conversation isn’t wedged until the busy TTL expires.
      // We hold the token here, so release is owner-checked.
      await drainNextQueued(payload.conversationId, runAgentSlug, slotToken).catch(() => {});
    }

    // A refused dispatch (agent disabled, no provider, resolution failure)
    // previously left the thread SILENT — the user mentioned the agent and
    // nothing happened. Surface the refusal for interactive mentions. Twin
    // mentions stay silent (background persona; a refusal notice would be
    // noise), and resultForward callers get the failure via their callback.
    if (!(body.success && body.sessionId) && eventType !== "USER_MENTIONED" && !resultForwardUrl && payload.conversationId) {
      const refusal = body.error ?? "the run could not be started";
      // No approval from the sender's browser: keep the mention, and let the reply's button (the
      // dashboard draws it from `clawApproval`) set up their passkey and start it (lib/approval-retry.ts).
      const approvalRetry = refusal === RUN_APPROVAL_REQUIRED
        ? await keepApprovalRetry({
            userId: targetUserId,
            task,
            agentSlug: runAgentSlug,
            orgId: agent.orgId,
            conversationId: payload.conversationId,
            channelId: payload.channelId,
            eventType,
            ...(resolvedParentProvider ? { provider: resolvedParentProvider } : {}),
          }, sessionContext).catch((err) => {
            log.warn("Failed to keep the mention for after approval", { error: errMsg(err) });
            return undefined;
          })
        : undefined;
      const notice = /disabled/i.test(refusal)
        ? systemNote(`**${agent.slug}** is currently disabled — an admin can re-enable it in the agent dashboard.`)
        : refusal === RUN_APPROVAL_REQUIRED
          ? systemNote(
              approvalRetry
                ? `A passkey is required before I can run for you. Set it up below and I'll pick up your message.`
                : `A passkey is required before I can run for you. Set it up in [Claw settings](${CONFIG.frontendUrl}v3/settings), then mention me again.`,
            )
          : systemNote(`I couldn't start this request: ${refusal}`);
      await postAgentMessage(
        { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
        {
          channelId: payload.channelId,
          conversationId: payload.conversationId,
          markdownText: notice,
          metadata: {
            contentFormat: "markdown",
            ...(approvalRetry
              ? { clawApproval: { retryToken: approvalRetry, userId: payload.userId, conversationId: payload.conversationId } }
              : {}),
          },
        }
      ).catch((err) =>
        log.warn("Failed to post dispatch-refusal notice", { error: errMsg(err) }),
      );
      log.warn(`Dispatch refused for agent=${agent.slug} conv=${payload.conversationId}: ${refusal}`);
    }
    }; // end dispatchRunForTarget

    if (eventType === "USER_MENTIONED") {
      // BUG FIX (multi-mention): fire ONE twin run per eligible mentioned user
      // instead of dropping any message that tags more than one user. Route
      // guards above already ensured this is the digital-twin agent.
      //
      // Eligibility (registered in claw-auth + digitalTwinEnabled + resolvable
      // Spaces workspaceId) is checked HERE — after the ack — once per mentioned
      // user, so an opted-out / unresolvable user is skipped individually
      // without dropping the rest.
      const mentioned = Array.from(
        new Set((payload as { mentionedUserIds?: string[] }).mentionedUserIds ?? []),
      );
      const twins: Array<{ userId: string; workspaceId: string; respondPolicy: string }> = [];
      for (const uid of mentioned) {
        const clawTwinUserId = await resolveClawUserIdForSpacesIdentity(uid).catch(() => undefined);
        const u = clawTwinUserId ? await userRepository.findById(clawTwinUserId).catch(() => null) : null;
        if (!clawTwinUserId || !u) {
          log.info(`Twin: skipping ${uid} — not registered in claw-auth`);
          continue;
        }
        if (!u.digitalTwinEnabled) {
          log.info(`Twin: skipping ${uid} — Digital Twin disabled`);
          continue;
        }
        // The twin agent must be allowed to act for the MENTIONED user (a
        // stored delegation, or their own recent interaction) — the sender's
        // event is no proof for them. null → skip, as before.
        const twinAuth = await resolveAgentSpacesAuth({
          clawAgentId: agent.id,
          userId: uid,
          workspaceId: spacesEventWorkspaceId ?? payload.workspaceId ?? null,
          caller: "webhook",
        });
        if (!twinAuth?.workspaceId) {
          log.info(`Twin: skipping ${uid} — agent may not act for this user in Spaces`);
          continue;
        }
        twins.push({
          userId: clawTwinUserId,
          workspaceId: twinAuth.workspaceId,
          respondPolicy: (u as { digitalTwinRespondPolicy?: string }).digitalTwinRespondPolicy ?? "learned",
        });
      }
      if (twins.length === 0) {
        log.info(`Twin: no eligible mentioned users among [${mentioned.join(", ")}] — nothing to dispatch`);
        return;
      }
      // Per-iteration isolation: one user's dispatch failure (a /run 5xx, a
      // provider-resolution throw, flaky creds) must NEVER abort the loop and
      // silently drop the remaining mentioned users — that would just relocate
      // the very multi-mention bug we're fixing.
      for (const twin of twins) {
        try {
          if (twin.respondPolicy === "learned" && !(await twinGateAllowsDispatch(twin.userId, payload, log))) continue;
          await dispatchRunForTarget(twin.userId, twin.workspaceId);
        } catch (err) {
          log.error(`Twin dispatch failed for user ${twin.userId} — other mentioned users unaffected`, {
            error: errMsg(err),
          });
        }
      }
      return;
    }

    // Conversation mode (APP_MENTIONED / DIRECT_MESSAGE): a single run as the
    // sender — one call, sender is the target, no twin workspaceId. Behavior
    // unchanged from before the per-target refactor.
    //
    // Invocation whitelist: this is the "someone called the agent" path, so
    // gate it on agent.config.privacy before dispatch. Denied callers get the
    // same shape of notice as a disabled agent (per product decision), never a
    // silent drop. Twin (USER_MENTIONED) runs above are a persona of the
    // mentioned user, not an agent call, so they are intentionally not gated.
    {
      const invocRow = await agentRepository.findBySlug(agent.slug, agent.orgId ?? undefined).catch(() => null);
      // The whitelist stores Claw user ids — compare against the canonical
      // sender, not the raw workspace membership id.
      if (invocRow && !isAgentInvocableBy(invocRow.config as Record<string, unknown> | null, clawSenderId)) {
        log.warn(`Invocation denied (not whitelisted) agent=${agent.slug} userId=${clawSenderId} conv=${payload.conversationId}`);
        if (payload.conversationId) {
          await postAgentMessage(
            { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
            {
              channelId: payload.channelId,
              conversationId: payload.conversationId,
              markdownText: systemNote(`**${agent.slug}** is restricted — you don't have access to it. Ask the agent's owner to add you.`),
              metadata: { contentFormat: "markdown" },
            }
          ).catch((err) =>
            log.warn("Failed to post invocation-denied notice", { error: errMsg(err) }),
          );
        }
        if (payload.conversationId) {
          await drainNextQueued(payload.conversationId, agent.slug, slotToken).catch(() => {});
        }
        return;
      }
    }
    await dispatchRunForTarget(clawSenderId, payload.workspaceId);
  } catch (err) {
    log.error("Error forwarding:", { error: errMsg(err) });
    if (eventType !== "USER_MENTIONED" && payload.conversationId) {
      await drainNextQueued(payload.conversationId, agent.slug, slotToken).catch(() => {});
    }
  }
}

/**
 * Clear the Spaces "agent is working" pill for one session.
 *
 * Every terminal path must call this — completed, failed, cancelled, stopped.
 * It used to be inline in the `completed` branch of /webhook/result, which made
 * it unreachable for `/stop` (prod 2026-09-28: the pill kept showing the last
 * tool label after the stop confirmation had already posted, until the 10-minute
 * Redis TTL). It is idempotent, so a path that is unsure whether another already
 * cleared should just call it.
 */
export async function clearSpacesAgentProgress(
  sessionId: string,
  ctx: {
    conversationId?: string | undefined;
    channelId?: string | undefined;
    agentSlug?: string | undefined;
    agentName?: string | undefined;
    spacesAppUserId?: string | undefined;
    bot?: BotRef | undefined;
  } | null | undefined,
): Promise<void> {
  if (!ctx) return;
  await emitAgentProgressDone({
    sessionId,
    conversationId: ctx.conversationId,
    channelId: ctx.channelId,
    agentSlug: ctx.agentSlug,
    agentName: ctx.agentName,
    spacesAppUserId: ctx.spacesAppUserId,
    bot: ctx.bot,
  });
}

interface StopReconcileSummary {
  stopped: number;
  cleaned: number;
  queued: number;
  hadRunningRows: boolean;
}

export async function reconcileStoppedRuns(conversationId: string, targetAgentSlug: string): Promise<StopReconcileSummary> {
  const runningRuns = (await agentRunRepository.listRunningByConversation(conversationId))
    .filter((run) => run.agentSlug === targetAgentSlug);
  const queued = await clearQueue(conversationId, targetAgentSlug);
  await refreshQueueNotice({ conversationId, agentSlug: targetAgentSlug }, { kind: "cleared", discarded: queued });

  const summary: StopReconcileSummary = {
    stopped: 0,
    cleaned: 0,
    queued,
    hadRunningRows: runningRuns.length > 0,
  };
  if (runningRuns.length === 0) return summary;

  const cleanedAgentSlugs = new Set<string>();
  for (const run of runningRuns) {
    try {
      // Kill run-recovery for this run FIRST, so the watchdog can't resurrect
      // the aborted run later ("no heartbeat before timeout" → retry →
      // re-dispatch that posts anyway). Independent of the pod-cancel result
      // below: even if the cancel call fails or the run lives on another pod,
      // the pending retry must be dropped. Best-effort — never block the
      // actual cancel on this. (finalizeOrphanedRun repeats it idempotently
      // on the orphan path.)
      await cancelRunRecovery(run.sessionId).catch((err) =>
        clog.warn(`[stop] cancelRunRecovery failed for ${run.sessionId}: ${errMsg(err)}`),
      );
      // Acts for the run's owner.
      const cancelled = await cancelRun(run.sessionId, run.userId ?? "");
      if (cancelled.status !== 200) {
        clog.warn(`[stop] cancel run ${run.sessionId} returned HTTP ${cancelled.status}`);
        continue;
      }

      const body = cancelled.body as { status?: string; ownerPod?: string };
      if (body.status === "cancelled" || body.status === "forwarded") {
        summary.stopped++;
        clog.info(
          body.status === "cancelled"
            ? `[stop] cancelled run ${run.sessionId} for conv ${conversationId}`
            : `[stop] run ${run.sessionId} cancel forwarded to pod ${body.ownerPod ?? "unknown"}`,
        );
        // Drop the spinner here rather than waiting for the run's own terminal
        // callback: we just called cancelRunRecovery above, so that callback
        // will classify as "stale" and take an early return. Clearing at the
        // source also covers a cancel that kills the run before it can post
        // back at all. Idempotent, so the callback path clearing again is fine.
        if (USE_EPHEMERAL_PROGRESS) {
          await clearSpacesAgentProgress(
            run.sessionId,
            await resolveSessionContext(run.sessionId, conversationId, run.agentSlug).catch(() => null),
          );
        }
        continue;
      }

      clog.info(`[stop] run ${run.sessionId} not cancellable (status=${body.status ?? "unknown"}) for conv ${conversationId}`);
      if (body.status === "not_running") {
        const cleaned = await finalizeOrphanedRun(run, "orphaned run cleaned by /stop", "stop");
        if (cleaned) {
          summary.cleaned++;
          cleanedAgentSlugs.add(run.agentSlug);
        }
      }
    } catch (err) {
      clog.warn(`[stop] reconcile failed for run ${run.sessionId} conv ${conversationId}: ${errMsg(err)}`);
    }
  }

  for (const agentSlug of cleanedAgentSlugs) {
    await drainNextQueued(conversationId, agentSlug).catch((err) =>
      clog.warn(`[stop] orphan drain failed for conv ${conversationId}: ${errMsg(err)}`),
    );
  }
  return summary;
}

// ── Mid-run message queue helpers (see lib/message-queue.ts) ────────────
// Re-dispatch a queued message as a fresh run (runFor). Minimal replay:
// the agent’s thread memory is preserved by the persisted claw session, so we
// ship identity + task only (not the full first-turn history/skills payload).
async function redispatchQueuedMessage(msg: QueuedMessage): Promise<void> {
  let queuedOrgId = msg.orgId
    ?? (await prisma.user.findUnique({ where: { id: msg.userId }, select: { orgId: true } }))?.orgId;
  if (!queuedOrgId) {
    const ctx = await getSessionByConv(msg.conversationId, msg.agentSlug).catch(() => null);
    const conversationOrgId = ctx?.agentOrgId
      ?? (await prisma.agentRun.findFirst({
        where: { conversationId: msg.conversationId, agentSlug: msg.agentSlug },
        orderBy: { startedAt: "desc" },
        select: { orgId: true },
      }))?.orgId;
    const agent = conversationOrgId
      ? await prisma.agent.findUnique({
        where: { orgId_slug: { orgId: conversationOrgId, slug: msg.agentSlug } },
        select: { orgId: true },
      })
      : null;
    queuedOrgId = agent?.orgId;
  }
  if (!queuedOrgId) {
    throw new Error(`queued redispatch missing orgId for conv=${msg.conversationId} agent=${msg.agentSlug} user=${msg.userId}`);
  }
  const agentRow = await prisma.agent.findUnique({
    where: { orgId_slug: { orgId: queuedOrgId, slug: msg.agentSlug } },
    select: {
      id: true,
      orgId: true,
      slug: true,
      spacesAppId: true,
      config: true,
    },
  });
  if (!agentRow) {
    throw new Error(`queued redispatch: agent not found conv=${msg.conversationId} agent=${msg.agentSlug} org=${queuedOrgId}`);
  }
  const workspaceId = msg.workspaceId
    ?? (await getWorkspaceIdForUser(msg.userId, "webhook").catch(() => null));
  const bot: BotRef = { clawAgentId: agentRow.id, workspaceId: workspaceId ?? null };
  const botUserId = await botUserIdFor(bot);
  if (!botUserId) {
    throw new Error(`queued redispatch: agent is not added to the Spaces workspace conv=${msg.conversationId} agent=${msg.agentSlug} workspace=${workspaceId ?? "?"}`);
  }
  const traceId = createTraceId();
  const fastModeEnabled = await resolveFastMode(msg.conversationId, msg.agentSlug, agentRow.config);
  // Identity comes from the record's own top-level fields and the org ladder
  // above — never from anything nested in the record. An eventType the drain does
  // not replay yields NO actor, and that is thrown rather than dispatched without
  // one: the catch in drainNextQueued releases the slot and posts the dropped
  // notice, which is what this path has always done on a failed redispatch.
  const drainActor = actorForQueueDrain({
    userId: msg.userId,
    orgId: queuedOrgId,
    agentSlug: msg.agentSlug,
    eventType: msg.eventType,
  });
  if (!drainActor.ok) {
    throw new Error(
      `queued redispatch refused (${drainActor.error}) conv=${msg.conversationId} agent=${msg.agentSlug} user=${msg.userId}`,
    );
  }
  const drainBody = {
    userId: msg.userId,
    task: msg.task,
    conversationId: msg.conversationId,
    agentSlug: msg.agentSlug,
    orgId: queuedOrgId,
    eventType: msg.eventType,
    traceId,
    callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
    progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
    channelId: msg.channelId,
    ...(msg.context ? { context: msg.context } : {}),
    // Experiment epochs re-dispatched from the queue must keep their context,
    // else claw injects no experiment-ledger/-review tools on the retry.
    ...(msg.experiment ? { experiment: msg.experiment } : {}),
    // /record-skill refs must survive the hop too — /run re-binds them in
    // Redis under the fresh sessionId; without this the retried run's
    // analyze-skill-recording finds no registered recordings (404).
    ...(msg.recordingRefs?.length ? { recordingRefs: msg.recordingRefs } : {}),
    // A lock-contention retry already persisted its user message on the first
    // dispatch — skip re-persisting so the retry doesn't create a duplicate
    // root user row (branch). Proactively-queued mentions leave this unset and
    // persist normally on drain.
    ...(msg.alreadyPersisted ? { __skipUserMessagePersist: true } : {}),
    fastMode: fastModeEnabled,
  };
  // No runFor arm: there is nothing to fall back TO. A refusal here is an
  // authorization answer, and retrying around the boundary would make it
  // advisory. The throw keeps the queue's own failure semantics.
  const res = await dispatchSpacesRun({
    actor: drainActor.actor,
    subject: { userId: msg.userId, orgId: queuedOrgId },
    body: stripIdentityFields(drainBody),
  });
  if (!res.ok) {
    throw new Error(`run for queued message failed with HTTP ${res.status}: ${res.error}`);
  }
  const queuedContext: SessionContext = {
    mentionedUserId: botUserId,
    senderId: msg.userId,
    senderName: msg.senderName ?? msg.userId,
    channelId: msg.channelId,
    channelName: msg.channelName ?? msg.channelId,
    conversationId: msg.conversationId,
    task: msg.task,
    agentId: agentRow.id,
    agentOrgId: agentRow.orgId,
    agentSlug: agentRow.slug,
    responseMode: "conversation",
    bot,
    spacesAppId: agentRow.spacesAppId ?? "",
    spacesAppUserId: botUserId,
    traceId,
    rootAgentSlug: agentRow.slug,
    ...(workspaceId ? { workspaceId } : {}),
    ...(msg.resultForwardUrl ? { resultForwardUrl: msg.resultForwardUrl } : {}),
    ...(msg.resolveMentions ? { resolveMentions: msg.resolveMentions } : {}),
  };
  await setSession(res.sessionId, queuedContext);
  if (msg.queueReason === "interrupt_followup") {
    void emitAgentWorkingSignal({
      sessionId: res.sessionId,
      conversationId: msg.conversationId,
      channelId: msg.channelId,
      agentSlug: msg.agentSlug,
      agentName: queuedContext.agentName,
      spacesAppUserId: botUserId,
      bot,
      toolLabel: "Picked up your new message — continuing from the summary above…",
    });
  }
  clog.info(`[msg-queue] registered queued session context sessionId=${res.sessionId} conv=${msg.conversationId} agent=${msg.agentSlug} workspaceId=${workspaceId ?? "(none)"}`);
}

// Drain the next queued message for a conversation, or release the slot when
// the queue is empty. Called from the /webhook/result finalizer (no token) and
// the same-request dispatch-failure paths (token in hand). The slot stays HELD
// when a message is re-dispatched (that run becomes the active one) and its TTL
// is refreshed so a long drain-chain can't let the marker expire mid-flight; it
// is released only when nothing remains to run. Release is owner-checked when a
// `token` is supplied, so a late finalizer can't delete a newer run's slot.
export async function drainNextQueued(conversationId: string, agentSlug: string, token?: string | null, twinUserScopeId?: string): Promise<void> {
  if (!conversationId || !agentSlug) return;
  const next = await dequeueMessage(conversationId, agentSlug, twinUserScopeId);
  if (!next) {
    await releaseSlot(conversationId, agentSlug, token ?? undefined, twinUserScopeId);
    return;
  }
  const noticeScope = { conversationId, agentSlug, twinUserScopeId };
  try {
    // Twin and messaging-channel FIFO entries carry a fully-built replay blob
    // (dispatchPayload + sessionContext) and are replayed VERBATIM (approval
    // mode and channel delivery preserved, user message created fresh on
    // drain). Conversation-mode entries carry a thin task and re-derive
    // context — the legacy path.
    if (next.dispatchPayload && next.sessionContext) {
      await redispatchStoredQueuedMessage(next);
    } else {
      await redispatchQueuedMessage(next);
    }
    // Hand the slot to the freshly re-dispatched run: bump the TTL so it owns
    // the conversation for a full window rather than inheriting the remaining
    // time from the run that just finished.
    await refreshSlot(conversationId, agentSlug, undefined, twinUserScopeId);
    clog.info(`[msg-queue] conv ${conversationId} agent ${agentSlug}${twinUserScopeId ? ` owner ${twinUserScopeId}` : ""}: dispatched queued eventId=${next.eventId}`);
    const remaining = await queueDepth(conversationId, agentSlug, twinUserScopeId);
    await refreshQueueNotice(noticeScope, remaining > 0 ? { kind: "queued", depth: remaining } : { kind: "drained" });
  } catch (err) {
    clog.warn(`[msg-queue] conv ${conversationId} agent ${agentSlug}: redispatch failed, releasing slot: ${errMsg(err)}`);
    await releaseSlot(conversationId, agentSlug, token ?? undefined, twinUserScopeId);
    const target = await queueNoticeTargetFor(next);
    if (target) await postDroppedNotice(target, 1, "It could not be started after the previous reply finished.");
    const remaining = await queueDepth(conversationId, agentSlug, twinUserScopeId);
    await refreshQueueNotice(noticeScope, remaining > 0 ? { kind: "queued", depth: remaining } : { kind: "cleared", discarded: 0 });
  }
}

// Re-dispatch a PROACTIVELY-queued twin tag by replaying its stored, fully-built
// run payload verbatim. Unlike redispatchQueuedMessage (which rebuilds
// a conversation-mode context), this preserves approval mode + the per-turn
// mention context exactly as the original would have dispatched. CRITICAL: it
// does NOT set __skipUserMessagePersist — a proactively queued tag never
// dispatched, so its user ChatMessage must be created NOW (this is what keeps the
// chat sequential: one query + reply at a time, no branch). A fresh traceId is
// minted per drained attempt.
async function redispatchStoredQueuedMessage(msg: QueuedMessage): Promise<void> {
  const traceId = createTraceId();
  // Identity comes from the queue record's own field, which the enqueuing code
  // wrote, not from the stored payload it is carrying. The payload is a blob:
  // whatever put it in Redis would otherwise decide who the run acts as.
  if (!msg.userId) {
    throw new Error(`queued twin redispatch has no user conv=${msg.conversationId} agent=${msg.agentSlug}`);
  }
  // The record's own org is REQUIRED, not best-effort. It used to be applied
  // only `if (msg.orgId)`, so a record without one let the stored blob's orgId
  // reach the run — the one place nested identity could still decide anything.
  if (!msg.orgId) {
    throw new Error(
      `queued twin redispatch has no org conv=${msg.conversationId} agent=${msg.agentSlug} user=${msg.userId}`,
    );
  }
  // The stored blob is normalised against the replay allowlist
  // (lib/queued-run-payload.ts), which is what drops identity and credentials
  // from records written before the writers stopped storing them. A key in
  // NEITHER list means the record disagrees with the contract, so this refuses
  // rather than replaying something nobody vouched for — drainNextQueued's
  // catch releases the slot and posts the dropped-message notice.
  const replay = normalizeQueuedRunPayload(msg.dispatchPayload);
  if (!replay.ok) {
    throw new Error(
      `queued twin redispatch: stored payload has unsupported field(s) ${replay.unsupported.join(", ")} conv=${msg.conversationId} agent=${msg.agentSlug}`,
    );
  }
  if (replay.dropped.length > 0) {
    clog.info(
      `[msg-queue] drain dropped ${replay.dropped.join(", ")} from the stored payload conv=${msg.conversationId} agent=${msg.agentSlug}`,
    );
  }
  const dispatch: Record<string, unknown> = { ...replay.body, traceId };

  // Identity for the actor comes from the record's own top-level fields, never
  // from the blob it carries. The kind is the LITERAL `queueReplay` — the one
  // kind this door ever mints — so nothing here reads an actor out of stored
  // text or picks one from the blob's shape. Which writer a record came from
  // changes only what the replay ALLOWLIST lets through, never who is acting.
  const drainActor = actorForQueueReplay({
    userId: msg.userId,
    orgId: msg.orgId,
    agentSlug: msg.agentSlug,
    eventType: msg.eventType,
  });
  // A mint failure is TERMINAL. Falling back to runFor here would dispatch a
  // record whose provenance we could not establish, with no actor and therefore
  // no body check at all — strictly worse than refusing it. The throw keeps the
  // queue's own failure semantics: drainNextQueued releases the slot and posts
  // the dropped-message notice.
  if (!drainActor.ok) {
    throw new Error(
      `queued redispatch refused (${drainActor.error}) conv=${msg.conversationId} agent=${msg.agentSlug} user=${msg.userId}`,
    );
  }

  // One door, and its answer is final. Both stored-blob writers are inside the
  // queueReplay grant, so there is nothing left to route around it: an
  // ungranted field or a triggerSource outside the allowlist is refused HERE,
  // by the same boundary every other surface goes through.
  const res = await dispatchSpacesRun({
    actor: drainActor.actor,
    subject: { userId: msg.userId, orgId: msg.orgId },
    body: dispatch,
    // The blob no longer carries the credentials its first dispatch resolved,
    // so the run layer resolves fresh ones — and it must do so on the SAME
    // ladder the writer used, or a drained turn runs on different credentials
    // than its live sibling would have.
    //
    // The twin writer resolved for the OWNER (resolveProvidersForDispatch with
    // targetUserId); the channel writer resolved for the AGENT
    // (resolveAgentProviderConfigs), which is the run layer's own default. So
    // this opts in only for a twin record, and the twin is identified by
    // `twinUserScopeId` — a TOP-LEVEL field the twin writer sets and the
    // channel writer does not. Taken from the record, never from the blob's
    // shape, for the same reason the actor is.
    //
    // For a twin it also brings refuseLostProviderIntent into play, ending a
    // drain whose stored provider is gone rather than substituting another.
    ...(msg.twinUserScopeId ? { resolveProvidersForSubject: true } : {}),
  });
  if (!res.ok) {
    throw new Error(
      `run for queued message failed conv=${msg.conversationId} owner=${msg.twinUserScopeId ?? "?"}: HTTP ${res.status}: ${res.error}`,
    );
  }
  const sessionId = res.sessionId;
  const sessionContext = { ...(msg.sessionContext as unknown as SessionContext), traceId };
  await setSession(sessionId, sessionContext);
  if (sessionContext.channelDelivery) {
    const target = sessionContext.channelDelivery;
    await attachSlotSession(msg.conversationId, msg.agentSlug, sessionId).catch(() => {});
    const { rememberActiveRun } = await import("../../surfaces/messaging/commands.js");
    await rememberActiveRun(target.connectedSurfaceId, target.chatId, { sessionId, agentSlug: msg.agentSlug, startedAt: Date.now() });
    clog.info(`[msg-queue] redispatched queued ${target.channel} message sessionId=${sessionId} conv=${msg.conversationId}`);
    return;
  }
  await registerRunRecovery({
    rootSessionId: sessionId,
    maxRetries: CONFIG.runRecoveryMaxRetries,
    timeoutMs: CONFIG.runRecoveryTimeoutMs,
    retryBackoffMs: CONFIG.runRecoveryBackoffMs,
    dispatchPayload: dispatch as unknown as Parameters<typeof registerRunRecovery>[0]["dispatchPayload"],
    sessionContext,
  });
  clog.info(`[twin-queue] redispatched queued twin sessionId=${sessionId} conv=${msg.conversationId} owner=${msg.twinUserScopeId ?? "?"}`);
}

// ── Automation webhook handler (its /webhook/:agentSlug route is off) ───────
//
// Why this exists, and why we don't reuse `/run`:
//   - `POST /claw/api/v1/run` (run.ts:243) is the user-facing dispatcher — it
//     reads cookies via `requireAuth`, only opens the S2S backdoor for testing,
//     and runs ~230 lines of attached-context / mention-expansion / chat-message
//     bookkeeping the spaces automation engine doesn't need (and shouldn't
//     trigger). Routing automations through it conflates two clients.
//   - The public Spaces event webhook shape is different from the automation
//     contract. Automations send `{sessionId, task, userId, callbackUrl, ...}`
//     and need the final callback to resume the workflow step.
//   - The target agent must be path-bound. The old bare `/webhook` route took
//     `agentSlug` from the body, which made the endpoint too broad.
setAutomationRunDispatcher(async (run) => {
  let status = 200;
  let body: unknown;
  const replayBody: Record<string, unknown> = { ...run.body };
  if (typeof replayBody["callbackSecretEnc"] === "string") {
    replayBody["callbackSecret"] = decryptSurfaceSecret(replayBody["callbackSecretEnc"], "queued callback secret");
    delete replayBody["callbackSecretEnc"];
  }
  const mockRes = {
    headersSent: false,
    status(n: number) { status = n; return this; },
    json(o: unknown) { body = o; return this; },
    type(_: string) { return this; },
    send(t: unknown) { body = t; return this; },
  } as unknown as Response;
  const mockReq = { body: replayBody, headers: {} } as unknown as Request;
  await handleAutomationWebhook(mockReq, mockRes, run.agentSlug, run.orgId, { queuedRunAdmitted: true });
  return { status, body };
});

export async function handleAutomationWebhook(
  req: Request,
  res: Response,
  pathAgentSlug: string,
  pathAgentOrgId?: string | null,
  opts?: { queuedRunAdmitted?: boolean },
): Promise<void> {
  const payload = req.body as {
    sessionId?: string;
    agentSlug?: string;
    task?: string;
    userId?: string;
    userName?: string;
    userEmail?: string;
    callbackUrl?: string;
    callbackSecret?: string;
    context?: string;
    conversationId?: string | null;
    channelId?: string | null;
    channelName?: string | null;
    workspaceId?: string | null;
    allowWriteInReadOnlyJob?: boolean;
    executionProfile?: "sdlc";
    sdlcContext?: Record<string, unknown>;
    /** "agent": the run is the agent's own, no person in it (POST /automation, lib/agent-owned-run.ts). */
    runAs?: "agent";
  };

  // A Spaces automation fires on events nobody triggered: its run is the agent's own.
  const agentOwned = payload.runAs === "agent";
  const { sessionId, callbackUrl, callbackSecret, context } = payload;
  const userId = agentOwned ? AGENT_RUN_USER : payload.userId;
  let task = payload.task;
  const agentSlug = pathAgentSlug;
  if (payload.agentSlug && payload.agentSlug !== pathAgentSlug) {
    res
      .status(400)
      .json({ success: false, error: `body agentSlug does not match path agent "${pathAgentSlug}"` });
    return;
  }

  // Field validation — fail fast with specific errors so the spaces side can
  // surface the actual problem instead of a generic 500 from claw-pod.
  const missing: string[] = [];
  if (!sessionId) missing.push("sessionId");
  if (!task) missing.push("task");
  if (!userId) missing.push("userId");
  if (!callbackUrl) missing.push("callbackUrl");
  if (missing.length > 0) {
    res.status(400).json({ success: false, error: `missing required fields: ${missing.join(", ")}` });
    return;
  }
  if (callbackSecret !== undefined && (typeof callbackSecret !== "string" || callbackSecret.length > 256)) {
    res.status(400).json({
      success: false,
      error: "callbackSecret must be a string of at most 256 characters",
    });
    return;
  }
  const externalResultCallback: ExternalResultCallbackConfig | undefined =
    callbackUrl && callbackSecret
      ? { url: callbackUrl, encryptedSecret: encryptSurfaceSecret(callbackSecret) }
      : undefined;

  // Agent existence + enabled check. Without this, spaces fires the run and
  // only finds out it was rejected when the (never-arriving) callback never
  // fires — turning a bad-slug typo into a silent hang on the automation side.
  // Phase-2 Design A: scope to the triggering user's org (global fallback when
  // unresolved).
  const automationOrgId = agentOwned ? (pathAgentOrgId ?? null) : await orgIdForSpacesUser(userId, "scheduled-job", pathAgentOrgId ?? undefined);
  if (!automationOrgId) {
    clog.error(
      `[webhook/automation-run] orgId is required userId=${userId} agentSlug=${agentSlug} sessionId=${sessionId} callbackUrl=${callbackUrl ?? "none"}`,
    );
    res.status(400).json({ success: false, error: "orgId is required" });
    return;
  }
  // `payload.userId` is the raw, workspace-scoped Spaces membership id. Use
  // it only to resolve the tenant; every Claw-owned row and pod dispatch must
  // use the canonical local user id.
  const workspaceId = payload.workspaceId ?? undefined;
  const clawUserId = agentOwned ? AGENT_RUN_USER : await resolveClawUserIdForSpacesIdentity(userId!, workspaceId).catch(() => undefined);
  if (!clawUserId) {
    clog.error(`[webhook/automation-run] canonical user miss spacesUserId=${userId} workspaceId=${workspaceId ?? "none"} sessionId=${sessionId}`);
    res.status(400).json({ success: false, error: "user identity could not be resolved" });
    return;
  }
  // Display name for automation-run messages. senderId must stay the canonical
  // id, but senderName is rendered to humans — the raw `claw-user-<uuid>` id
  // must never be what a user reads.
  const senderUser = agentOwned ? null : await prisma.user.findUnique({ where: { id: clawUserId }, select: { name: true, email: true } });
  const senderDisplayName = agentOwned ? "Automation" : (senderUser?.name ?? "").trim() || senderUser?.email || clawUserId;
  const agent = await agentRepository.findBySlug(agentSlug, automationOrgId);
  if (!agent) {
    clog.warn(
      `[webhook/automation-run] agent org-scoped miss slug=${agentSlug} orgId=${automationOrgId ?? "none"} userId=${userId} sessionId=${sessionId}`,
    );
    res.status(404).json({ success: false, error: `agent "${agentSlug}" not found` });
    return;
  }
  if (!agent.enabled) {
    res.status(403).json({ success: false, error: `agent "${agentSlug}" is disabled` });
    return;
  }
  // Invocation whitelist — automations run under `userId` (the run owner); gate
  // them exactly like a human caller so "all surfaces" holds. The whitelist
  // stores Claw user ids — compare against the canonical `clawUserId`, not the
  // raw workspace membership id. Refused like disabled (403), which the
  // automation callback surfaces to the trigger.
  if (!agentOwned && !isAgentInvocableBy(agent.config as Record<string, unknown> | null, clawUserId)) {
    clog.warn(`[webhook/automation-run] invocation denied (not whitelisted) agent=${agentSlug} userId=${clawUserId} sessionId=${sessionId}`);
    res.status(403).json({ success: false, error: `agent "${agentSlug}" is restricted — you don't have access to it` });
    return;
  }

  // Flatten the rich-text/HTML the Spaces automation builder sends (authored
  // prompt + resolved message.content, both HTML) to plain text so the agent
  // reads a clean prompt instead of <p>/<span> markup. No-op on plain strings.
  if (task) {
    task = htmlToPlainText(task);
  }

  // Workflow-step idempotency. The automation engine retries a step whose
  // async result hasn't arrived within its (~20s) ack window, re-sending the
  // SAME dispatch id suffixed `:retry-N` (observed prod 2026-07-08: a 24s run
  // executed 4x — original + retry-1..3). Every re-send of one step must map to
  // the ONE already-running run: dedupe on the retry-stripped step id for the
  // lifetime of a plausible run. Deliberately conversation-INDEPENDENT —
  // workflow steps are usually conversation-less, which skips the
  // (conversation, agent) key below — and the reply is a 200 ack (not 409) so
  // the engine keeps waiting for the original run's result instead of
  // error-retrying. The engine ALSO uses `:retry-N` for its output-validation
  // retry (run-agent.step.ts handleValidationFailure), which re-asks the agent
  // after the previous attempt finished and failed its output check. A higher
  // retry number is therefore a new attempt and runs; only a same-or-older
  // attempt is absorbed (lib/automation-step-dedup.ts).
  if (typeof sessionId === "string" && sessionId.length > 0) {
    try {
      const step = await claimAutomationStep(redisService.getConnection(), agentSlug, sessionId);
      if (step.kind === "absorb") {
        clog.info(
          `[webhook/automation-run] step retry absorbed step=${step.stepBaseId} incoming=${sessionId} holder=${step.holder} agent=${agentSlug}`,
        );
        res.status(200).json({ success: true, sessionId: step.holder, deduplicated: true });
        return;
      }
      if (step.kind === "run-new-attempt") {
        clog.info(
          `[webhook/automation-run] step retry accepted as a new attempt step=${step.stepBaseId} incoming=${sessionId} previous=${step.previous} agent=${agentSlug}`,
        );
      }
    } catch (err) {
      clog.warn(
        `[webhook/automation-run] step dedup check failed session=${sessionId} agent=${agentSlug}: ${errMsg(err)}`,
      );
    }
  }

  if (typeof payload.conversationId === "string" && payload.conversationId.length > 0) {
    const dedupKey = automationRunDedupKey(payload.conversationId, agentSlug);
    try {
      const redis = redisService.getConnection();
      const acquired = await redis.set(dedupKey, sessionId!, "EX", AUTOMATION_RUN_DEDUP_TTL, "NX");
      if (acquired !== "OK") {
        const holder = await redis.get(dedupKey);
        if (holder && holder !== sessionId) {
          clog.warn(
            `[webhook/automation-run] duplicate automation run rejected conversationId=${payload.conversationId} agentSlug=${agentSlug} incomingSessionId=${sessionId} holderSessionId=${holder}`,
          );
          res.status(409).json({
            success: false,
            error: "duplicate automation run for this conversation and agent already in progress",
            deduplicated: true,
          });
          return;
        }
      }
    } catch (err) {
      clog.warn(
        `[webhook/automation-run] automation dedup check failed conversationId=${payload.conversationId} agentSlug=${agentSlug} sessionId=${sessionId}: ${errMsg(err)}`,
      );
    }
  }

  // Interpose on the result whenever the agent has a Spaces bot identity. When
  // we do, we route claw's callback back through claw-auth's /webhook/result
  // (instead of straight to the automation's callback) so we can resolve the
  // agent's plain `@Name`/`@email` mentions into clickable/notifying Spaces
  // mentions before the automation's REPLY_ON_MESSAGE posts them. The automation
  // has no human session, so resolution uses the agent's bot in the automation's
  // workspace — it does NOT need conversationId/channelId.
  // We deliberately do NOT gate on conversationId/channelId: automations that
  // create a NEW conversation have no conversationId at call time, yet still
  // need their mentions resolved (the resolve-and-forward path posts nothing
  // itself — it forwards the resolved text to the automation's callback, which
  // creates the conversation). Without a bot identity we keep the original
  // direct-callback behavior (no interposition, no mention resolution).
  const automationBot: BotRef = { clawAgentId: agent.id, workspaceId: payload.workspaceId ?? null };
  const automationBotUserId = callbackUrl ? await botUserIdFor(automationBot) : "";
  const interpose = Boolean(callbackUrl && automationBotUserId);
  let automationSlotToken: string | null = null;
  const releaseAutomationSlot = async (): Promise<void> => {
    if (automationSlotToken && payload.conversationId) {
      await drainNextQueued(payload.conversationId, agentSlug, automationSlotToken).catch(() => {});
    }
  };
  if (interpose && payload.conversationId) {
    const slot = await tryAcquireSlot(payload.conversationId, agentSlug);
    automationSlotToken = slot;
    if (!slot) {
      const queuedMsg: QueuedMessage = {
        eventId: `automation:${sessionId}`,
        conversationId: payload.conversationId,
        channelId: payload.channelId ?? "",
        ...(payload.channelName ? { channelName: payload.channelName } : {}),
        userId: clawUserId,
        agentSlug,
        orgId: agent.orgId,
        ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
        task: task!,
        eventType: "automation",
        ...(context ? { context } : {}),
        resultForwardUrl: callbackUrl!,
        resolveMentions: true,
        ts: Date.now(),
      };
      const enq = await enqueueMessage(queuedMsg);
      clog.info(
        `[webhook/automation-run] conv ${payload.conversationId} busy — queued automation session=${sessionId} enqueued=${enq.enqueued} deduped=${enq.deduped} full=${enq.full} pos=${enq.position}`,
      );
      if (enq.enqueued || enq.deduped) {
        res.status(202).json({ success: true, queued: true, sessionId });
      } else {
        res
          .status(enq.full ? 429 : 503)
          .json({
            success: false,
            error: enq.full ? "conversation queue is full" : "failed to queue automation run",
          });
      }
      return;
    }
  }
  if (interpose) {
    const sessionContext: SessionContext = {
      mentionedUserId: automationBotUserId,
      senderId: clawUserId,
      senderName: senderDisplayName,
      // conversationId/channelId may be absent for new-conversation automations.
      // The resolve-and-forward path doesn't read them; default to "" so the
      // typed context stays valid.
      channelId: payload.channelId ?? "",
      channelName: payload.channelName ?? payload.channelId ?? "",
      conversationId: payload.conversationId ?? "",
      // The automation's workspace — scopes the mention resolver's user lookups
      // (byName/byEmail/byHandle) so @email/@name resolve to the single user in
      // THIS workspace instead of matching the same person across workspaces
      // (treated as ambiguous → mention left raw). The bot app-user has no
      // workspace, so this must come from the automation dispatch.
      ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
      task: task!,
      agentId: agent.id,
      agentOrgId: agent.orgId,
      agentSlug: agent.slug,
      agentName: agent.name,
      responseMode: "conversation",
      bot: automationBot,
      spacesAppId: agent.spacesAppId ?? "",
      spacesAppUserId: automationBotUserId,
      rootAgentSlug: agent.slug,
      // Explicit automation marker — routes/mcp.ts keys the app-mode Spaces
      // MCP swap on this (not on the resolveMentions proxy).
      isAutomation: true,
      triggerSource: "automation",
      // Forward the resolved result to the automation's original callback (so
      // step-1.output.result carries clickable mentions) instead of posting a
      // bot message, and turn on mention resolution for that forward.
      ...(externalResultCallback
        ? { externalResultCallback }
        : { resultForwardUrl: callbackUrl!, resolveMentions: true }),
    };
    await setSession(sessionId!, sessionContext);
  }

  // Do NOT create an AgentRun row here. runFor (start-run) preserves this trusted
  // sessionId and inserts the run row itself, deriving triggerSource="automation" from
  // eventType. A pre-insert under OUR sessionId created a SECOND row that no
  // execution or result callback ever referenced — it sat "running" forever
  // (the Control Center double-run report, 2026-07-08, and the ~1,400 zombie
  // rows the orphan-finalizer swept). CC visibility is unaffected: the
  // start-run insert happens within the runFor call below.

  // Proxy to claw-pod's internal /run. When interposing (see above) we route
  // claw's callback through claw-auth's own /webhook/result so we can resolve
  // mentions before forwarding to the automation's callback. That endpoint is
  // requireResultToken-gated, so we mint a per-run token and pass it; claw
  // echoes it as `x-session-token` on the callback. When NOT interposing we
  // pass the automation's callbackUrl straight through, as before.
  const clawCallbackUrl =
    interpose || externalResultCallback ? `${CONFIG.internalUrl}/claw/api/v1/webhook/result` : callbackUrl;

  // Read-only enforcement for automation runs lives in CODE (isReadOnlyJob), so
  // the write EXCEPTION is code-driven too — the CALLER declares it. When the
  // dispatch asks for it (the error-pipeline runner sets allowWriteInReadOnlyJob
  // so it can fix → build → push → PR), we merge it into the forwarded
  // agentConfig; claw already honors that flag on both gates (tool-palette strip
  // + sbx-git routing). Any caller that doesn't send it stays read-only, and no
  // per-agent DB flag is needed. Workflow-engine steps (`wf-` session ids) get
  // it too; Spaces automations (`<runId>:<step>`) never match and stay
  // read-only (lib/automation-write-policy.ts).
  const sdlcProfile =
    payload.executionProfile === "sdlc" &&
    agentSlug === SDLC_AGENT_SLUG &&
    callerService(req) !== undefined;
  const allowSandboxWrite = automationRunAllowsSandboxWrite({
    sessionId,
    requested: payload.allowWriteInReadOnlyJob,
    sdlcProfile,
  });
  const baseAgentConfig = (agent.config as Record<string, unknown> | null) ?? {};
  // SDLC tools are merged in start-run for any run carrying hub context.
  const forwardedAgentConfig: Record<string, unknown> | undefined =
    agent.config || allowSandboxWrite
      ? {
          ...baseAgentConfig,
          ...(allowSandboxWrite ? { allowWriteInReadOnlyJob: true } : {}),
          ...(sdlcProfile ? { sdlcContext: payload.sdlcContext } : {}),
        }
      : undefined;
  const resultToken = interpose
    ? mintSessionToken({
        sessionId: sessionId!,
        userId: clawUserId,
        agentSlug,
        ...(agent.spacesAppId ? { spacesAppId: agent.spacesAppId } : {}),
        ttlSeconds: 3600,
      })
    : undefined;
  const fastModeEnabled = await resolveFastMode(payload.conversationId, agentSlug, forwardedAgentConfig);

  // Resolve the agent's configured provider so an automation run uses the same
  // (premium) model a human chat would — not the platform default. Headless:
  // [AUTODBG] instrument the whole dispatch window — automations were observed
  // stalling silently right after [agent-run] start (no forward, no error).
  clog.info(
    `[webhook] AUTODBG ${sessionId}: after AgentRun.start — resolving provider configs (agent=${agentSlug}, interpose=${interpose})`,
  );
  const __t0 = process.hrtime.bigint();
  let providerConfigs: Awaited<ReturnType<typeof resolveAgentProviderConfigs>>["providerConfigs"] = {};
  let providerOrder: Awaited<ReturnType<typeof resolveAgentProviderConfigs>>["providerOrder"] = [];
  let providerParent: string | undefined;
  try {
    // headlessBulk: this handler serves automations, external webhooks, and
    // the error-pipeline runner — the per-agent automationProvider downgrade
    // applies here (never to human chat/mention dispatches).
    ({
      providerConfigs,
      providerOrder,
      parent: providerParent,
    } = await resolveAgentProviderConfigs(agent, { headlessBulk: automationRunIsHeadlessBulk(sessionId) }));
  } catch (provErr) {
    clog.error(
      `[webhook] AUTODBG ${sessionId}: resolveAgentProviderConfigs THREW: ${provErr instanceof Error ? provErr.stack || provErr.message : String(provErr)}`,
    );
    await releaseAutomationSlot();
    res.status(502).json({ success: false, error: "provider config resolution failed" });
    return;
  }
  const __provMs = Number((process.hrtime.bigint() - __t0) / 1_000_000n);
  const runCapped = isWriteAutomationAgent(baseAgentConfig);
  const runQueueKey = agentRunQueueKey(agent.orgId, agentSlug);
  let runSlotHeld = false;
  const releaseRunSlot = async (): Promise<void> => {
    if (runSlotHeld) await releaseAutomationRun(runQueueKey, sessionId!);
  };
  if (runCapped && !sdlcProfile) {
    runSlotHeld = opts?.queuedRunAdmitted === true || (await admitAutomationRun(runQueueKey, sessionId!));
    if (!runSlotHeld) {
      await releaseAutomationSlot();
      const queuedBody: Record<string, unknown> = { ...payload };
      if (typeof callbackSecret === "string") {
        delete queuedBody["callbackSecret"];
        queuedBody["callbackSecretEnc"] = encryptSurfaceSecret(callbackSecret);
      }
      const enq = await enqueueAutomationRun(runQueueKey, {
        sessionId: sessionId!,
        agentSlug,
        orgId: pathAgentOrgId ?? null,
        body: queuedBody,
        enqueuedAt: Date.now(),
        attempts: 0,
      }).catch((err) => {
        clog.warn(`[webhook/automation-run] agent queue enqueue failed agent=${runQueueKey} session=${sessionId}: ${errMsg(err)}`);
        return null;
      });
      clog.info(
        `[webhook/automation-run] agent ${runQueueKey} at cap — queued session=${sessionId} enqueued=${enq?.enqueued} deduped=${enq?.deduped} full=${enq?.full} pos=${enq?.position}`,
      );
      if (enq && (enq.enqueued || enq.deduped)) {
        res.status(202).json({ success: true, queued: true, sessionId });
      } else {
        res
          .status(enq?.full ? 429 : 503)
          .json({ success: false, error: enq?.full ? "agent automation queue is full" : "failed to queue automation run" });
      }
      return;
    }
  }
  clog.info(
    `[webhook] AUTODBG ${sessionId}: provider configs resolved in ${__provMs}ms (configs=${Object.keys(providerConfigs).length}, order=${providerOrder.length}) — starting the run`,
  );

  // ── Site 4, through the one door ─────────────────────────────────────────
  // The LAST Spaces run-start to migrate. The actor is the LITERAL `automation`
  // kind, minted from this handler's own server-resolved identity (see
  // actorForAutomation for the three entries' provenance). The dispatch is the
  // same body it always was, minus three things the boundary owns or forbids:
  // identity travels as the SUBJECT, not fields; `userName`/`userEmail` are
  // dropped (unreachable on the HTTP path — the route strips them — and set by
  // no internal entry); and `sessionToken` is dropped as the PROVEN no-op it is
  // (start-run.ts mints its own and never reads the body's).
  //
  // No runFor fallback: a boundary refusal is an authorization answer, and the
  // automation engine is told so (the same success/refusal passthrough below).
  const automationActor = actorForAutomation({
    userId: clawUserId,
    orgId: agent.orgId,
    agentSlug,
  });
  if (!automationActor.ok) {
    clog.error(`[webhook] automation actor refused for session ${sessionId}: ${automationActor.error}`);
    await releaseAutomationSlot();
    await releaseRunSlot();
    res.status(automationActor.status).json({ success: false, error: automationActor.error });
    return;
  }

  let runResult: StartRunResult;
  try {
    runResult = await dispatchSpacesRun({
      actor: automationActor.actor,
      subject: { userId: clawUserId!, orgId: agent.orgId },
      body: stripIdentityFields({
        sessionId,
        agentSlug,
        task,
        eventType: "automation",
        // SDLC callers are callback-driven and only need the accepted session
        // id here. Without detached mode this request enters the SSE bridge,
        // whose event-consumption loop can delay flushing the outer webhook
        // response during event-heavy setup runs. The Spaces backend then
        // times out even though Claw continues successfully.
        ...(sdlcProfile ? { detached: true } : {}),
        callbackUrl: clawCallbackUrl,
        ...(forwardedAgentConfig ? { agentConfig: forwardedAgentConfig } : {}),
        fastMode: fastModeEnabled,
        // Primary provider — the pod keys its model off `provider` (defaults to
        // "spaces"/kimi when unset), so without this every automation ran on
        // the platform default regardless of the agent's configured provider.
        ...(providerParent ? { provider: providerParent } : {}),
        ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
        ...(providerOrder.length > 1 ? { providerOrder } : {}),
        ...(context ? { context } : {}),
        // The agent's own run gets its own conversation: the Spaces thread's history is the
        // people's who mentioned the agent there, sealed for them.
        ...(agentOwned
          ? { conversationId: agentRunConversationId(sessionId!) }
          : payload.conversationId ? { conversationId: payload.conversationId } : {}),
        ...(payload.channelId ? { channelId: payload.channelId } : {}),
        progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
      }),
    });
  } catch (err) {
    clog.error(
      `[webhook] AUTODBG starting the run failed for session ${sessionId} after ${Number((process.hrtime.bigint() - __t0) / 1_000_000n)}ms: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`,
    );
    await releaseAutomationSlot();
    await releaseRunSlot();
    res.status(502).json({ success: false, error: "failed to reach claw-pod" });
    return;
  }

  // Pass the run's answer through so the automation engine can distinguish
  // "claw rejected" from "claw-auth rejected".
  const status = runResult.ok ? (sdlcProfile ? 202 : 200) : runResult.status;
  const text = JSON.stringify(
    runResult.ok ? { success: true, sessionId: runResult.sessionId } : { success: false, error: runResult.error },
  );
  clog.info(
    `[webhook] AUTODBG ${sessionId}: run start responded status=${status} bodyLen=${text.length} body=${text.slice(0, 200)}`,
  );
  if (status < 200 || status >= 300) {
    await releaseAutomationSlot();
    await releaseRunSlot();
  }
  const runSessionId = runResult.ok ? runResult.sessionId : sessionId!;
  if (externalResultCallback && status >= 200 && status < 300) {
    const storedRun = await prisma.agentRun.findUnique({
      where: { sessionId: runSessionId },
      select: { metadata: true },
    });
    const metadata =
      storedRun?.metadata && typeof storedRun.metadata === "object" && !Array.isArray(storedRun.metadata)
        ? (storedRun.metadata as Record<string, unknown>)
        : {};
    await prisma.agentRun.update({
      where: { sessionId: runSessionId },
      data: { metadata: { ...metadata, externalResultCallback } },
    });
  }

  // Crash/stall resilience — ONLY for interposed runs. When interposing, the
  // result routes through claw-auth's /webhook/result (so recovery's stored
  // SessionContext + exhausted-notice poster apply) and we hold the agent's app
  // identity. We key recovery off the preserved authoritative sessionId so the
  // GCS idempotency marker and the
  // progress-heartbeat → root mapping line up. If claw-pod stalls without a
  // completed-result marker, the worker replays this payload under a fresh
  // session — idempotency-keyed, so a finished run is never re-forwarded (no
  // double workflow-step advance). Non-interpose runs callback straight to the
  // automation engine, which owns its own retry; we deliberately don't layer on.
  if (interpose && status >= 200 && status < 300) {
    const recoveryPayload = {
      userId: clawUserId,
      task: task!,
      conversationId: payload.conversationId ?? "",
      agentSlug,
      orgId: agent.orgId,
      eventType: "automation",
      traceId: "",
      callbackUrl: clawCallbackUrl!,
      progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
      channelId: payload.channelId ?? "",
      ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
      ...(resultToken ? { sessionToken: resultToken } : {}),
      ...(forwardedAgentConfig ? { agentConfig: forwardedAgentConfig } : {}),
      fastMode: fastModeEnabled,
      ...(Object.keys(providerConfigs).length > 0 ? { providerConfigs } : {}),
      ...(providerOrder.length > 1 ? { providerOrder } : {}),
      // Primary provider must survive a recovery replay too — without it the
      // retried run silently downgrades to the platform default.
      ...(providerParent ? { provider: providerParent } : {}),
      ...(context ? { context } : {}),
    };
    const recoveryCtx: RecoverySessionContext = {
      mentionedUserId: automationBotUserId,
      senderId: clawUserId,
      senderName: senderDisplayName,
      channelId: payload.channelId ?? "",
      channelName: payload.channelName ?? payload.channelId ?? "",
      conversationId: payload.conversationId ?? "",
      task: task!,
      agentId: agent.id,
      agentOrgId: agent.orgId ?? null,
      agentSlug: agent.slug,
      agentName: agent.name,
      responseMode: "conversation",
      bot: automationBot,
      spacesAppId: agent.spacesAppId ?? "",
      spacesAppUserId: automationBotUserId,
      ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
      // Explicit automation marker — see SessionContext.isAutomation. Set
      // unconditionally: a plain-callback automation (no externalResultCallback,
      // no interpose) otherwise carries NEITHER forward flag, and a recovery
      // replay of it would be indistinguishable from an interactive run.
      isAutomation: true,
      // Carry the automation's forward target through recovery. claw calls back
      // with its own sessionId (misses the Redis session keyed by the dispatch
      // id), so /webhook/result resolves ctx from THIS recovery context. Mirror
      // the interpose session (line ~2252): forward the result to the
      // automation's callback instead of posting to a (nonexistent) channel.
      ...(externalResultCallback
        ? { externalResultCallback }
        : interpose
          ? { resultForwardUrl: callbackUrl!, resolveMentions: true }
          : {}),
    };
    await registerRunRecovery({
      rootSessionId: runSessionId,
      maxRetries: CONFIG.runRecoveryMaxRetries,
      timeoutMs: CONFIG.runRecoveryTimeoutMs,
      retryBackoffMs: CONFIG.runRecoveryBackoffMs,
      dispatchPayload: recoveryPayload,
      sessionContext: recoveryCtx,
    }).catch((err) => {
      clog.warn(
        `[webhook] registerRunRecovery non-fatal for ${runSessionId}: ${errMsg(err)}`,
      );
    });
  }

  res.status(status).type("application/json").send(text);
}
