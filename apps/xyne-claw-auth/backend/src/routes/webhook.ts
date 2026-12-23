/**
 * Webhook handler for Xyne Spaces app events.
 *
 * POST /webhook       — receives USER_MENTIONED events, starts xyne-claw for the mentioned user
 * POST /webhook/result — callback from xyne-claw, sends result to mentioned user's DM with approve/decline
 */

import { sealCard } from "../lib/card-signing.js";
import { AGENT_RUN_USER, agentRunConversationId, isAgentRunUser, retrySession } from "../lib/agent-owned-run.js";
import { agentAppId, findAgentInstall } from "../lib/spaces-agent-client.js";
import { handleAgentConversationCancel, handleAgentConversationProgress, handleAgentConversationTurn } from "../lib/agent-conversation.js";
import { recordThreadUploads } from "../lib/conversation-artifact-signals.js";
import { Router, type Request, type Response } from "express";
import { errMsg } from "../lib/errors.js";
import {
  deliveredDesignCommand,
  recordDeliveredArtifacts,
  type DeliveredDesignShare,
  type DeliveredLiveArtifact,
} from "../lib/delivered-artifacts.js";
import { publishDesignShareMessage } from "../lib/design-share-message.js";
import crypto from "node:crypto";
import { claimAutomationStep } from "../lib/automation-step-dedup.js";
import { automationRunAllowsSandboxWrite, automationRunIsHeadlessBulk } from "../lib/automation-write-policy.js";
import { CONFIG } from "../config.js";
import {
  agentRepository,
  userRepository,
  userAgentConfigRepository,
  agentRunRepository,
  chatMessageRepository,
  agentChainWorkflowRepository,
  activeGoalRepository,
} from "../repositories/index.js";
// Direct import: route tests stub the index with factories lacking this.
import { clawMetricsFields } from "../repositories/agentRunRepository.js";
import type { DraftAgentSpec } from "../lib/agent-card.js";
import { createAgentQueueError, draftCardCarriesReply, postAgentDraftCard, draftSpecFromCreateAgentParams } from "../lib/agent-draft-card.js";
import { toResolvedAgent, type ResolvedAgent } from "../lib/resolved-agent.js";
import { stripLeadingAgentMention } from "../lib/strip-agent-mention.js";
import { resolveUserSpacesAuth, resolveAgentSpacesAuth, clawAgentIdForSlug } from "../surfaces/spaces/user-auth.js";
import { IMMEDIATE_TASK_COMMAND_RE, RECORD_SKILL_COMMAND_RE, isVideoAttachment, videoFileExtension, SDLC_AGENT_SLUG } from "xyne-claw-shared";
import { resolveAgentProviderConfigs } from "../lib/agent-provider-config.js";
import { resolveProvidersForDispatch } from "../lib/provider-resolution.js";
import { dispatchLocalHarnessRun, pinnedModelForProvider, resolveLocalHarnessTarget } from "../lib/local-harness.js";
import { expandSpacesMentions, resolveUnboundMentions } from "xyne-claw-shared/mcp/mention-transform";
import { type RunDispatchResult } from "../lib/dispatch-run.js";
import { startRun, type StartRunResult } from "../lib/start-run.js";
import { hasPasskey } from "../lib/data-plane.js";
import { rememberRunClawUserToken, takeEventClawUserToken } from "../lib/spaces-request-auth.js";
import { keepApprovalRetry, RUN_APPROVAL_REQUIRED, runApprovalNotice, type ApprovalRetry } from "../lib/approval-retry.js";
import { runAttachmentRefsEnabled, uploadRunAttachment } from "../lib/run-attachment-store.js";
import { twinGateAllowsDispatch } from "../services/twinMentionIntake.js";
import { handleTwinApprovalResult, withTwinSuffix } from "../services/twinResultDelivery.js";
import { buildSpacesMentionLookups } from "../lib/mention-lookups.js";
import { mintSessionToken } from "../lib/session-tokens.js";
import { coerceAutomationForwardResult } from "../lib/automation-result.js";
import { continueExperimentAfterResult } from "../loop-graph/specs/experiment.js";
import { resolveFastMode } from "../lib/fast-mode.js";
import { acquireTwinSlot, renameTwinSlot, releaseTwinSlot } from "../lib/twin-limiter.js";
import { isGoalTurn, normalizeGoalCondition, persistGoalStart, recordTurnAndDecide } from "../services/goalRelooper.js";
import {
  tryAcquireSlot,
  releaseSlot,
  refreshSlot,
  attachSlotSession,
  enqueueMessage,
  dequeueMessage,
  clearQueue,
  queueDepth,
  type QueuedMessage,
} from "../lib/message-queue.js";
import { createTraceId, createLogger } from "../logger.js";
import { prisma } from "../db.js";
import { redisService } from "../redis.js";
import { EVENT_HEADER, FLOW_ACTION_PURPOSE, verifySpacesEvent, type SpacesEvent } from "../lib/spaces-delegation.js";
import { claimEventJti } from "../lib/spaces-event-replay.js";
import { publishLiveEvent } from "../lib/live-conversation-bus.js";
import { deliverXyneAiFlow, resolveXyneAiCardTarget } from "../lib/flow-card-delivery.js";
import { renderAgentProfileCard, renderAgentProfileListCard, renderAgentSummaryCard } from "../lib/agent-card-render.js";
import { renderConnectorSuggestCard, renderProviderSuggestCard } from "../lib/connector-card-render.js";
import { buildWriteApprovalCardFlow, formatActionDescription, mintWriteCardAction, readPendingWriteAction } from "../lib/write-card-render.js";
import { unregisteredUserTemplate } from "../constants.js";
import {
  registerRunRecovery,
  touchRunRecovery,
  handleRunCompletion,
  classifyRunRecoveryCallback,
  cancelRunRecovery,
  getRecoveryContextForSession,
  type RecoverySessionContext,
} from "../queue/run-recovery-worker.js";
import { appendCitations, buildThreadCitationMeta } from "../lib/citations.js";
import { cleanSpacesAnswer, friendlyRunError, stripWorkingNote } from "../lib/answer-cleanup.js";
import { htmlToPlainText } from "../lib/html-to-text.js";
import {
  parseChainWorkflowDefinition,
  resolveChainEdgeMode,
  evaluateChainToolConditions,
  evaluateChainCommandConditions,
  resolveChainResultText,
  summarizeChainToolInvocations,
  type ChainWorkflowDefinition,
  type ChainWorkflowEdge,
  type ChainWorkflowNode,
} from "../lib/chain-workflow.js";
import { persistBase64ChatAttachments, type Base64Attachment } from "../services/chatAttachmentService.js";
import { markFilesPostedToThread, type PersistedFile } from "../lib/thread-posted-files.js";
import { getSpacesUserWorkspaceId, getWorkspaceIdForUser } from "../lib/spaces-db.js";
import { ensureUserExists, orgIdForSpacesUser, resolveClawUserIdForSpacesIdentity, spacesUserIdForClawUser } from "../lib/users-jit.js";
import { finalizeOrphanedRun } from "../services/orphan-run-finalizer.js";
import { requireResultToken, resultRun } from "../middleware/require-auth.js";
import { guard } from "../acl/guard.js";
import { currentPrincipal, enterAs, runAs } from "../acl/principal.js";
import { sharedRuns, threadRuns } from "../acl/policies/agent-run.js";
import { userPrincipal } from "../acl/identity.js";
import { queuedPrincipal } from "../lib/queued-principal.js";
import { appEventSender, automationPrincipal, resolveResultContext, RUN_EVENT_TYPES, senderWritesConversation } from "./webhook-acl.js";
import * as session from "../acl/policies/session.js";
import { sendStoredExternalResultCallback, isInternalCallbackOrigin, isAllowedExternalCallbackUrl, type ExternalResultCallbackConfig } from "../surfaces/external-api/delivery.js";
import { decryptSurfaceSecret, encryptSurfaceSecret } from "../lib/surface-resolver.js";
import {
  admitAutomationRun,
  agentRunQueueKey,
  isWriteAutomationAgent,
  enqueueAutomationRun,
  releaseAutomationRun,
  scheduleAgentRunQueueDrain,
  setAutomationRunDispatcher,
} from "../lib/agent-run-queue.js";
import { deliverSlackResult } from "../surfaces/slack/delivery.js";
import { deliverChannelResult, enqueueOutbound } from "../surfaces/messaging/delivery.js";
import { sendInterimMessage } from "../surfaces/messaging/interim.js";
import { claimOrQueue } from "../lib/conversation-gate.js";
import { buildHandoffContext, downloadRootAttachments, mergeHandoffAttachments, toRootAttachmentRefs } from "../lib/workflow-handoff.js";
import {
  getActivePlanCard,
  setActivePlanCard,
  clearActivePlanCard,
  setPlanExecMeta,
  getPlanExecMeta,
  clearPlanExecMeta,
  normalizePlanTitle,
  filterToApprovedTitles,
  setPlanLastTodos,
  getPlanLastTodos,
  clearPlanLastTodos,
} from "../lib/session-context.js";
import { emitAgentWorkingSignal } from "../surfaces/spaces/client.js";
import { emitAgentProgressDone, emitAgentProgressWorking } from "../surfaces/spaces/agent-progress.js";
import { isProactivityRun } from "../agent-proactivity/tool-policy.js";
import { systemNote } from "../lib/notice-format.js";
import {
  buildWriteApprovalFlow,
  buildTwinApprovalFlow,
  buildUserQuestionFlow,
  buildCapacityRetryFlow,
  buildGoalSuggestionFlow,
  buildPlanFlow,
  buildCodeFlow,
  buildDiffFlow,
  buildChartFlow,
  buildPrFlow,
  prScreenId,
  isUiWidget,
  withSpacesAppId,
} from "xyne-claw-shared";
import { scheduleProviderRetry } from "../queue/provider-retry-worker.js";
import type { TwinDelivery, UiWidget, PrProvider, PrStatus, FlowDefinition } from "xyne-claw-shared";
import { isAgentInvocableBy } from "xyne-claw-shared";
import { isSupportedInboundAttachment } from "xyne-claw-shared";
import type { Todo } from "xyne-claw-shared";

import { countTrailingBase64Padding, safePathSegment } from "../lib/url-path.js";
import { callbackFetch, internalFetch, safeFetch } from "../lib/safe-fetch.js";
import { usageHeaders, type UsageScope } from "../lib/http.js";
import { revealAnswerBody, revealProgressBody } from "../lib/reveal-answer.js";

const clog = createLogger("webhook");

/** Inbound attachment downloads are buffered; files routinely outgrow safeFetch's 10 MB default. */
const ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;

/** A run that died because the model provider was over capacity (429 / quota /
 *  overloaded / 5xx after fallback), as opposed to a real agent error. */
function isCapacityFailure(payload: { status?: string; error?: unknown; emptyReason?: string }): boolean {
  if (payload.emptyReason === "provider_capacity") return true;
  if (payload.status !== "failed") return false;
  const e = String(payload.error ?? "").toLowerCase();
  return /\b429\b|\b50[234]\b|quota|rate.?limit|overloaded|over capacity|service unavailable|too many requests/.test(e);
}

/**
 * Schedule an auto-retry when a run failed on PLATFORM provider capacity.
 *
 * Interactive → post a card and poll with it; automation → poll silently and
 * only surface if it gives up. Scoped to the platform provider (litellm/spaces):
 * re-dispatching a BYO provider needs cred reconstruction we defer. Returns
 * true if a retry was scheduled (interactive callers use it to suppress the
 * generic failure notice).
 */
/**
 * Why the model refused this run, for the thread, when the run failed on a model call the
 * provider turned down for good (claw agent.ts isPermanentProviderDetail). Null otherwise.
 */
function modelRefusalNotice(rawErr: string): string | null {
  if (/data plane: ref-unavailable/i.test(rawErr)) {
    return "I couldn't respond: part of this conversation is no longer available to me. Start a new thread and try again.";
  }
  const status = /provider error (40[0-4]|413|422)\b/i.exec(rawErr)?.[1];
  switch (status) {
    case undefined:
      return null;
    case "402":
      return "I couldn't respond: the model provider says this agent's key is over its budget. An admin can raise the budget, or switch the agent's model in its settings.";
    case "401":
    case "403":
      return "I couldn't respond: the model provider refused this request. This agent's key isn't allowed to use its model, or the model can't read this kind of input (for example images). Switch the agent's model in its settings, or ask without the attachment.";
    case "404":
      return "I couldn't respond: this agent's model wasn't found at its provider. Pick another model in the agent's settings.";
    default:
      return "I couldn't respond: the model provider rejected this request, for example because it's too large or has an attachment the model can't read. Try a shorter message, or ask without the attachment.";
  }
}

async function scheduleCapacityRetryIfNeeded(
  ctx: SessionContext,
  payload: { sessionId?: string; status?: string; error?: unknown; emptyReason?: string; provider?: string; model?: string },
  interactive: boolean,
): Promise<boolean> {
  // Experiments run their own recovery loop (experiment supervisor); don't
  // double-drive them.
  if (ctx.isExperiment) return false;
  if (!isCapacityFailure(payload)) return false;
  const provider = payload.provider ?? ctx.provider;
  const isPlatform = !provider || provider === "litellm" || provider === "spaces";
  if (!isPlatform) return false;
  // channelId is only needed to POST the card — a channel-less automation
  // (pure API caller) must still get the silent retry.
  if (!ctx.agentSlug || !ctx.agentOrgId || !ctx.conversationId || !ctx.senderId) return false;
  if (interactive && !ctx.channelId) return false;

  const retryToken = crypto.randomUUID();
  const redispatch = {
    userId: ctx.senderId,
    task: ctx.task ?? "",
    agentSlug: ctx.agentSlug,
    orgId: ctx.agentOrgId,
    conversationId: ctx.conversationId,
    channelId: ctx.channelId ?? "",
    ...(ctx.runApproval ? { runApproval: ctx.runApproval } : {}),
    ...(ctx.runMessage ? { message: ctx.runMessage } : {}),
    ...(ctx.spacesAgent ? { spacesAgent: ctx.spacesAgent } : {}),
    // Automation retries MUST re-declare their run type: claw's read-only tool
    // gating (isReadOnlyJob) keys on eventType, and losing it would hand the
    // retried automation write tools the original never had.
    ...(ctx.resultForwardUrl ? { eventType: "automation" } : {}),
    ...(provider ? { provider } : {}),
    ...(ctx.resultForwardUrl ? { resultForwardUrl: ctx.resultForwardUrl } : {}),
    ...(isAgentRunUser(ctx.senderId) ? { agentOwned: true } : {}),
    ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
    ...(payload.sessionId ? { fromSessionId: payload.sessionId } : {}),
  };

  let card: { messageId: string; spacesAppId?: string } | undefined;
  if (interactive) {
    try {
      const flow = sealCard(withSpacesAppId(
        buildCapacityRetryFlow(provider ?? "the model", {
          agentSlug: ctx.agentSlug,
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          userId: ctx.senderId,
          retryToken,
          phase: "pending",
        }),
        ctx.spacesAppId,
      ));
      const posted = (await spacesAppFetch("/chat/postMessage", {
        channelId: ctx.channelId,
        conversationId: ctx.conversationId,
        flow,
        userId: ctx.spacesAppUserId,
      }, ctx.bot)) as { messageId?: string; id?: string };
      const messageId = posted?.messageId ?? posted?.id;
      if (messageId) card = { messageId, ...(ctx.spacesAppId ? { spacesAppId: ctx.spacesAppId } : {}) };
    } catch (err) {
      clog.warn("[capacity-retry] failed to post card (scheduling silently):", err instanceof Error ? err.message : err);
    }
  }

  await scheduleProviderRetry({
    retryToken,
    provider: provider ?? "litellm",
    ...(payload.model ? { model: payload.model } : {}),
    automation: !!ctx.resultForwardUrl,
    redispatch,
    ...(card ? { card } : {}),
  });
  clog.info(`[capacity-retry] scheduled token=${retryToken} interactive=${interactive} automation=${!!ctx.resultForwardUrl} conv=${ctx.conversationId}`);
  return true;
}


const router = Router();

// ── Agent Chain Config Types ────────────────────────────────────────

interface ChainConditions {
  /** Tools that MUST have been called for the chain to trigger */
  toolsMustInclude?: string[];
  /** Tools that must NOT have been called (e.g. skip chain if error-related tool ran) */
  toolsMustExclude?: string[];
}

interface ChainOnComplete {
  /** Slug of the agent to trigger next */
  triggerAgent: string;
  /** Task template for the next agent. Supports {{result}} and {{agentSlug}} */
  task: string;
  /** Instructions for the LLM judge on when to CONTINUE vs STOP */
  judgeContext?: string;
  /** Deterministic conditions that must pass before triggering */
  conditions?: ChainConditions;
}

interface ChainOnFailure {
  /** Agent to trigger on failure, or null to do nothing */
  triggerAgent?: string | null;
  /** If true, post a message in thread notifying that chain was escalated */
  escalate?: boolean;
}

interface ChainConfig {
  onComplete?: ChainOnComplete;
  onFailure?: ChainOnFailure;
  maxRetries?: number;
  /** Max times the chain can loop back (for bidirectional chains like doctor↔RCA). Default 1 (no loops). */
  maxDepth?: number;
}

/**
 * LLM-as-judge: determines whether a chain should continue or stop
 * based on the agent's natural response. Uses a fast/cheap model.
 */
/** Call xyne-claw's /chain-judge endpoint to decide if a chain should continue */
async function judgeChainContinuation(
  agentResult: string,
  sourceAgent: string,
  targetAgent: string,
  taskTemplate?: string,
  userQuery?: string,
  judgeContext?: string,
  toolInvocations?: unknown,
  usage: UsageScope = {},
): Promise<"continue" | "stop"> {
  try {
    const invocationSummary = summarizeChainToolInvocations(toolInvocations);
    const res = await internalFetch(`${CONFIG.xyneClawUrl}/chain-judge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...serviceAuthHeaders("xyne-claw", "POST", `${CONFIG.xyneClawUrl}/chain-judge`),
        ...usageHeaders(usage),
      },
      body: JSON.stringify({
        agentResult,
        sourceAgent,
        targetAgent,
        taskTemplate,
        userQuery,
        judgeContext,
        ...(invocationSummary.length > 0 ? { toolInvocations: invocationSummary } : {}),
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (!res.ok) {
      clog.warn(`[chain-judge] FAIL-CLOSED: xyne-claw returned ${res.status} for ${sourceAgent} → ${targetAgent}, not traversing edge`);
      return "stop";
    }

    const data = (await res.json()) as { success: boolean; data?: { action: string; reason: string } };
    if (data.success && data.data) {
      clog.info(`[chain-judge] ${sourceAgent} → ${targetAgent}: ${data.data.action} (${data.data.reason})`);
      return data.data.action === "continue" ? "continue" : "stop";
    }

    clog.warn(`[chain-judge] FAIL-CLOSED: malformed response body for ${sourceAgent} → ${targetAgent}, not traversing edge`);
    return "stop";
  } catch (err) {
    clog.warn(
      `[chain-judge] FAIL-CLOSED: transport failure for ${sourceAgent} → ${targetAgent}, not traversing edge:`,
      err instanceof Error ? err.message : err,
    );
    return "stop";
  }
}

function parseChainConfig(agentConfig: Record<string, unknown> | null): ChainConfig | undefined {
  const chain = (agentConfig as Record<string, unknown> | null)?.["chain"];
  if (!chain || typeof chain !== "object") return undefined;
  return chain as ChainConfig;
}

const parseWorkflowDefinition = parseChainWorkflowDefinition;

function hasWorkflowCycle(workflow: ChainWorkflowDefinition): boolean {
  const nodeIds = workflow.nodes.map((node) => node.id);
  const graph = new Map<string, string[]>();
  for (const id of nodeIds) graph.set(id, []);
  for (const edge of workflow.edges) {
    const outgoing = graph.get(edge.fromNodeId);
    if (outgoing) outgoing.push(edge.toNodeId);
  }

  const color = new Map<string, 0 | 1 | 2>();
  for (const id of nodeIds) color.set(id, 0);

  const visit = (nodeId: string): boolean => {
    color.set(nodeId, 1);
    for (const next of graph.get(nodeId) ?? []) {
      const nextColor = color.get(next) ?? 0;
      if (nextColor === 1) return true;
      if (nextColor === 0 && visit(next)) return true;
    }
    color.set(nodeId, 2);
    return false;
  };

  for (const id of nodeIds) {
    if ((color.get(id) ?? 0) === 0 && visit(id)) return true;
  }

  return false;
}

async function selectNextWorkflowEdge(
  workflow: ChainWorkflowDefinition,
  currentAgentSlug: string,
  toolsUsed: string[],
  resultText: string,
  sourceTask: string,
  toolInvocations?: unknown,
  usage: UsageScope = {},
): Promise<{ edge: ChainWorkflowEdge; nextNode: ChainWorkflowNode } | null> {
  const currentNode = workflow.nodes.find((node) => node.agentSlug === currentAgentSlug);
  if (!currentNode) return null;

  const outgoingEdges = workflow.edges.filter((edge) => edge.fromNodeId === currentNode.id);
  for (const edge of outgoingEdges) {
    const nextNode = workflow.nodes.find((node) => node.id === edge.toNodeId);
    if (!nextNode) continue;

    const mode = resolveChainEdgeMode(edge);
    if (mode === "always") {
      return { edge, nextNode };
    }

    if (mode === "tools") {
      const matched = evaluateChainToolConditions({
        ...(edge.toolsMustInclude?.length ? { toolsMustInclude: edge.toolsMustInclude } : {}),
        ...(edge.toolsMustExclude?.length ? { toolsMustExclude: edge.toolsMustExclude } : {}),
      }, toolsUsed);
      if (matched) return { edge, nextNode };
      continue;
    }

    if (mode === "commands") {
      const matched = evaluateChainCommandConditions({
        ...(edge.commandsMustMatch?.length ? { commandsMustMatch: edge.commandsMustMatch } : {}),
        ...(edge.commandsMustNotMatch?.length ? { commandsMustNotMatch: edge.commandsMustNotMatch } : {}),
      }, toolInvocations);
      if (matched) return { edge, nextNode };
      continue;
    }

    const decision = await judgeChainContinuation(
      resultText,
      currentAgentSlug,
      nextNode.agentSlug,
      edge.taskTemplate ?? nextNode.taskTemplate,
      sourceTask,
      edge.judgeContext,
      toolInvocations,
      usage,
    );
    if (decision === "continue") return { edge, nextNode };
  }

  return null;
}

function interpolateChainTask(template: string, vars: Record<string, string>): string {
  let result = template;
  for (const [key, value] of Object.entries(vars)) {
    result = result.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), value);
  }
  return result;
}

import {
  type SessionContext,
  setSession,
  getSession,
  getSessionByConv,
  resolveSessionContext,
  ensureSessionContextOrg,
  deleteSession,
  automationRunDedupKey,
  AUTOMATION_RUN_DEDUP_TTL,
} from "../lib/session-context.js";
export { setSession, getSession, getSessionByConv, type SessionContext };
import { listConversationPrBindings, prBindingsContextBlock } from "../lib/pr-binding-context.js";
import {
  upsertWidgetBinding,
  findPrBindingByUrl,
  readPrBindingData,
  normalizePrUrl,
  setWidgetBindingStatus,
  upsertPlanBinding,
  findProposedPlanBinding,
  readPlanBindingData,
  markPlanBindingStatus,
} from "../lib/agent-widget-binding.js";
import { botBearer, botUserIdFor, spacesBotUrl, type BotRef } from "../lib/spaces-bot.js";


// ── Types ────────────────────────────────────────────────────────────

// Matches Spaces' AppEventAttachment shape from
// xyne-spaces/backend/src/apps/types/index.ts:39 — every field name MUST line up
// or we end up reading `undefined` ids and posting download URLs like
// `/api/attachments/undefined/download` (we hit this in prod, see logs around
// 06:04:19 on 2026-04-27 for callbackId d99e84b2).
interface WebhookAttachment {
  attachmentId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  fileUrl: string;
  width?: number;
  height?: number;
}

interface WebhookEvent {
  eventType: string;
  payload: {
    conversationId: string;
    messageId: string;
    content: string;
    cleanContent: string;
    createdAt: string | number;
    userId: string;
    senderName?: string;
    channelId: string;
    channelName?: string;
    projectId?: string;
    projectName?: string;
    mentionedUserIds?: string[];
    workspaceId?: string;
    attachments?: WebhookAttachment[];
  };
  timestamp: string;
}

import {
  spacesAppFetch,
  spacesAppFetchGet,
  spacesAppFetchMultipart,
  SpacesApiError,
  isFlowSchemaRejection,
} from "../surfaces/spaces/client.js";
import { postAgentMessage } from "../surfaces/spaces/post-message.js";
import {
  postDroppedNotice,
  publishQueueNotice,
  queueEventFor,
  queueNoticeTargetFor,
  refreshQueueNotice,
} from "../lib/queue-notice.js";
import { postGoalPhase, USE_EPHEMERAL_PROGRESS } from "../lib/goal-phase.js";
import { postGeneratedMarkdownFile } from "../lib/spaces-generated-file.js";
import { handleWebhookCommands, type PendingGoalStart } from "../lib/webhook-commands/index.js";
import {
  MAX_MESSAGE_CHARS,
  type OutgoingAttachment,
  prepareAgentResultForPosting,
} from "../surfaces/spaces/attachments.js";
import { internalServiceHeaders, isOwnUrl } from "../lib/internal-service-auth.js";
import { postOwnCallback } from "../lib/run-callbacks.js";
import { deskCanvasOf } from "../lib/callback-binding.js";
import { callerService, requireRuntime, requireSpacesService, serviceAuthHeaders } from "../lib/service-assertion.js";
import { cancelRun, runFor } from "../lib/run-control.js";
import { BrowserRun } from "../lib/transit.js";

/** Owner display name + id for an agent's card chin ("Created by @x"). */
/** Connectors shown before the card defers to "Browse MCPs". */

/** Agents listed on the roster card before it defers to "Browse agents". */

/** Connector cards the agent's suggest-connectors call queued for this reply. */
type PendingConnectorSuggestions = {
  serverTypes: string[];
  title?: string;
  listAll?: boolean;
};

/** AI provider cards the agent's suggest-providers call queued for this reply. */
type PendingProviderSuggestions = {
  providers: string[];
  title?: string;
  listAll?: boolean;
};




function recordParam(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function pendingActionTargetConversationId(action: Record<string, unknown>): string | undefined {
  const params = recordParam(action["params"]);
  const raw = params["conversationId"] ?? params["targetConversationId"];
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function pendingActionTargetChannelId(action: Record<string, unknown>): string | undefined {
  const params = recordParam(action["params"]);
  const raw = params["channelId"];
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

async function pendingActionTargetValidation(
  action: Record<string, unknown>,
  ctx: ApprovalCardTarget,
  bot: BotRef,
): Promise<{ error: string | null; channelName?: string }> {
  const conversationId = pendingActionTargetConversationId(action);
  const channelId = pendingActionTargetChannelId(action);

  if (action["tool"] === "create-agent" && ctx.agentOrgId) {
    const params = action["params"] && typeof action["params"] === "object" ? (action["params"] as Record<string, unknown>) : {};
    const error = await createAgentQueueError(params, ctx.agentOrgId);
    if (error) return { error };
  }

  if (action["tool"] === "user-send-message" && !!conversationId === !!channelId) {
    return { error: "provide exactly one target: use conversationId for an existing thread or channelId to post into a channel" };
  }

  if (conversationId) {
    try {
      await spacesAppFetchGet(
        `/chat/conversationReplies?conversationId=${encodeURIComponent(conversationId)}&limit=1`,
        bot,
      );
      return { error: null };
    } catch (err) {
      // Branch on the typed HTTP status, not message text. Only a definitive 404
      // rejects a conversation target; everything else (403 included, preserving
      // prior behavior) fails open so the Spaces API stays the final judge.
      const status = err instanceof SpacesApiError ? err.status : undefined;
      if (status === 404) {
        return { error: `conversation ${conversationId} not found — use a real Spaces conversation id, e.g. from the triggering thread` };
      }
      clog.warn(
        `[webhook/result] approval conversation lookup failed open tool=${String(action["tool"] ?? "")} conversationId=${conversationId} userId=${ctx.senderId} spacesAppId=${ctx.spacesAppId} status=${status ?? "n/a"} err=${(errMsg(err)).slice(0, 240)}`,
      );
      return { error: null };
    }
  }

  if (!channelId) return { error: null };

  try {
    const channel = (await spacesAppFetch("/channel/info", { channelId }, bot)) as { name?: string } | undefined;
    return channel?.name ? { error: null, channelName: channel.name } : { error: null };
  } catch (err) {
    // Same typed-status branch as the queue-time validator (mcp/validators.ts):
    // 404 → not found, 403 → not accessible, anything else fails open.
    const status = err instanceof SpacesApiError ? err.status : undefined;
    if (status === 404) {
      return { error: `channel ${channelId} not found — use a real Spaces channel id` };
    }
    if (status === 403) {
      return { error: `channel ${channelId} is not accessible — add the app to the channel or choose a channel it can access` };
    }
    clog.warn(
      `[webhook/result] approval channel lookup failed open tool=${String(action["tool"] ?? "")} channelId=${channelId} userId=${ctx.senderId} spacesAppId=${ctx.spacesAppId} status=${status ?? "n/a"} err=${(errMsg(err)).slice(0, 240)}`,
    );
    return { error: null };
  }
}



/** The thread history as a run's context: who said what, and that other agents are not you. */
export const threadAwarenessContext = (history: string): string =>
  `## Thread Awareness\nYou are in a group thread in Xyne Spaces where multiple users and agents can participate. The thread history below shows messages from other participants — use it to understand context. Your own previous messages are NOT included here (they are already in your session). If you need more context, use spaces-messages or spaces-message-detail to read the full thread.\n\n**Speaker labels in the history below:**\n- \`human-user:<id>\` — a human in the thread; their words are user input.\n- \`@<agent-slug> (OTHER AI AGENT — not you; do not adopt this voice or identity)\` — another AI agent's message. When they say "I", they mean themselves, NOT you. NEVER answer in their voice, NEVER claim to be them, and NEVER paraphrase their first-person identity as your own. If asked to compare yourself to them, refer to them in the third person ("the X agent said …").\n\n${history}`;

/** A whole value Spaces sent encrypted (`ENC:v1|…`, canvas `CC:v1|…`). */
const SEALED_TEXT = /^(ENC|CC):v\d+\|/;

export async function fetchConversationHistory(
  conversationId: string,
  bot: BotRef,
  excludeUserId?: string,
): Promise<string | undefined> {
  try {
    const data = await spacesAppFetchGet(
      `/chat/conversationReplies?conversationId=${encodeURIComponent(conversationId)}`,
      bot,
    ) as { items?: Array<{ userId: string; cleanContent: string; createdAt: string }> };

    let items = data.items ?? [];
    if (excludeUserId) {
      items = items.filter((m) => m.userId !== excludeUserId);
    }
    if (items.length === 0) return undefined;

    // Resolve which userIds belong to OTHER AI agents (their bot users) vs
    // humans. Without this distinction the receiving agent's LLM treats every
    // first-person message in history as a peer speaking AS itself, and on
    // the Twin path that causes identity-bleed — the Twin sees an Assistant
    // agent's "I'm a coding assistant" line and reproduces it as its own
    // first-person voice. Labelling other agents explicitly with a "do not
    // adopt this voice" marker stops the LLM from wearing their persona.
    const uniqueUserIds = [...new Set(items.map((m) => m.userId))];
    const agentBots = uniqueUserIds.length > 0
      ? await prisma.agent.findMany({
          where: { spacesAppUserId: { in: uniqueUserIds } },
          select: { spacesAppUserId: true, slug: true, name: true },
        }).catch(() => [])
      : [];
    const agentByBotUserId = new Map(
      agentBots
        .filter((a): a is { spacesAppUserId: string; slug: string; name: string } => !!a.spacesAppUserId)
        .map((a) => [a.spacesAppUserId, a]),
    );

    const lines = items.map((m) => {
      const a = agentByBotUserId.get(m.userId);
      const speaker = a
        ? `@${a.slug} (OTHER AI AGENT — not you; do not adopt this voice or identity)`
        : `human-user:${m.userId}`;
      // Never paste ciphertext into the prompt: a value Spaces left encrypted is named, not quoted.
      const text = SEALED_TEXT.test(m.cleanContent ?? "") ? "[message not readable here — read it with the Xyne Spaces messages tool]" : m.cleanContent;
      return `[${new Date(m.createdAt).toISOString()}] ${speaker}: ${text}`;
    });

    const wordLimit = CONFIG.webhookHistoryWordLimit;
    const kept: string[] = [];
    let words = 0;
    for (let i = lines.length - 1; i >= 0; i--) {
      const lineWords = lines[i]!.split(/\s+/).length;
      if (kept.length > 0 && words + lineWords > wordLimit) break;
      kept.unshift(lines[i]!);
      words += lineWords;
    }
    const omitted = lines.length - kept.length;
    const header = omitted > 0
      ? `Thread history (oldest → newest; ${omitted} older message${omitted === 1 ? "" : "s"} omitted to fit ~${wordLimit} words — read the FULL thread with the Xyne Spaces messages tool, conversationId ${conversationId}):`
      : `Thread history (oldest → newest):`;
    return `${header}\n${kept.join("\n")}`;
  } catch (err) {
    clog.warn("[webhook] Failed to fetch conversation history:", err);
    return undefined;
  }
}

// buildAppActionFrontmatter removed — replaced by buildTwinApprovalFlow from xyne-claw-shared

function rendersAgentDraftCard(action: Record<string, unknown>, ctx: SessionContext): boolean {
  if (action["tool"] !== "create-agent" || !ctx.agentSlug || !ctx.agentOrgId) return false;
  const params = action["params"] && typeof action["params"] === "object" ? (action["params"] as Record<string, unknown>) : {};
  return draftSpecFromCreateAgentParams(params) !== null;
}

/** Where a run's approval cards go, and as which agent. */
export type ApprovalCardTarget = Pick<
  SessionContext,
  "agentSlug" | "agentOrgId" | "senderId" | "channelId" | "conversationId" | "spacesAppUserId" | "spacesAppId" | "workspaceId"
>;

/**
 * The approval cards of a run whose result isn't posted to a thread by /webhook/result
 * (scheduled jobs, forwarded automations): in its thread or channel, else in the person's DM.
 * Never throws: a card that can't be posted is logged, and its write never runs.
 * Returns how many can be approved.
 */
export async function postRunApprovalCards(actions: unknown, target: ApprovalCardTarget, bot: BotRef): Promise<number> {
  if (!Array.isArray(actions) || actions.length === 0) return 0;
  let ctx = target;
  let sent = 0;
  try {
    if (!ctx.channelId) {
      // An agent's own run has no person to DM.
      if (isAgentRunUser(ctx.senderId)) {
        clog.warn(`[approval-cards] ${actions.length} write(s) of agent=${ctx.agentSlug} have no channel to be approved in`);
        return 0;
      }
      const targetUserId = await spacesUserIdForClawUser(ctx.senderId, ctx.workspaceId ?? null);
      const dm = (await spacesAppFetch("/channel/openDm", { targetUserId, ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}) }, bot)) as { channelId?: string };
      if (!dm.channelId) throw new Error("Spaces opened no DM");
      ctx = { ...ctx, channelId: dm.channelId, conversationId: "" };
    }
    // Whoever can see its thread approves an agent's own write, so the card must be in one.
    if (isAgentRunUser(ctx.senderId) && !ctx.conversationId) {
      clog.warn(`[approval-cards] ${actions.length} write(s) of agent=${ctx.agentSlug} have no thread to be approved in`);
      return 0;
    }
    for (const action of actions as Array<Record<string, unknown>>) {
      try {
        const targetValidation = await pendingActionTargetValidation(action, ctx, bot);
        if (targetValidation.error) {
          clog.info(`[approval-cards] skipped tool=${String(action["tool"] ?? "")}: ${targetValidation.error}`);
          continue;
        }
        if (await postWriteApprovalAction({ action, ctx, token: bot, targetValidation })) sent += 1;
      } catch (err) {
        clog.warn(`[approval-cards] card failed tool=${String(action["tool"] ?? "")}: ${errMsg(err)}`);
      }
    }
  } catch (err) {
    clog.warn(`[approval-cards] nowhere to post for agent=${ctx.agentSlug}: ${errMsg(err)}`);
  }
  clog.info(`[approval-cards] posted ${sent}/${actions.length} agent=${ctx.agentSlug} channelId=${ctx.channelId}`);
  return sent;
}

/** What a person outside Spaces (Slack, WhatsApp) is told about their run's approval cards. */
export function approvalCardsNote(sent: number, total: number): string {
  if (sent === 0) return "This needs your approval, but I couldn't send you the approval card in Xyne Spaces, so it won't run.";
  const where = `This needs your approval before it runs. The approval card${sent > 1 ? "s are" : " is"} in your DM with me in Xyne Spaces.`;
  return sent < total ? `${where} I couldn't send ${total - sent} of ${total}, so ${total - sent > 1 ? "those" : "that one"} won't run.` : where;
}

/** Callbacks of the runs an automation started (Spaces run-agent.step.ts, workflows v2). Other
 *  forwarded runs (email drafts, desk reports, untagged messages) answer in a draft nobody asked
 *  for: a write they want gets no card. */
const AUTOMATION_CALLBACK = /^\/api\/internal\/(?:automations|workflows-v2)\/claw-callback\//;
function isAutomationCallback(url: string): boolean {
  try {
    return AUTOMATION_CALLBACK.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** A Slack run's approval cards, in the person's Spaces DM: Slack can't carry the approver's browser signature. */
async function postSlackRunCards(actions: unknown, ctx: SessionContext): Promise<number> {
  try {
    if (!ctx.agentId) return 0;
    const workspaceId = await getWorkspaceIdForUser(ctx.senderId);
    if (!workspaceId) {
      clog.warn(`[approval-cards] no single Spaces workspace for Slack user=${ctx.senderId} agent=${ctx.agentSlug}`);
      return 0;
    }
    const bot: BotRef = { clawAgentId: ctx.agentId, workspaceId };
    const [spacesAppId, spacesAppUserId] = await Promise.all([agentAppId(ctx.agentId), botUserIdFor(bot)]);
    return await postRunApprovalCards(
      actions,
      { ...ctx, channelId: "", conversationId: "", workspaceId, spacesAppId: spacesAppId ?? "", spacesAppUserId },
      bot,
    );
  } catch (err) {
    clog.warn(`[approval-cards] Slack run's cards not posted agent=${ctx.agentSlug}: ${errMsg(err)}`);
    return 0;
  }
}

/** False when the agent draft of a create-agent write could not be put up for approval (the person was told). */
async function postWriteApprovalAction(args: {
  action: Record<string, unknown>;
  ctx: ApprovalCardTarget;
  token: BotRef;
  targetValidation: { channelName?: string };
  runOwnerId?: string | undefined;
}): Promise<boolean> {
  const { action, ctx, token, targetValidation } = args;
  const params = action["params"] as Record<string, unknown>;

  // create-agent renders the agent draft card, not the generic write card: it
  // is the same decision propose-agent raises, and the generic card truncates
  // the system prompt at 200 chars — the one thing a reviewer must read.
  if (action["tool"] === "create-agent" && ctx.agentSlug && ctx.agentOrgId) {
    const spec = draftSpecFromCreateAgentParams(params);
    if (spec) {
      const draft = await postAgentDraftCard({
        spec,
        ctx: {
          agentSlug: ctx.agentSlug,
          agentOrgId: ctx.agentOrgId,
          requesterId: ctx.senderId,
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          spacesAppUserId: ctx.spacesAppUserId,
          spacesAppId: ctx.spacesAppId,
          bot: token,
        },
        runOwnerId: args.runOwnerId ?? ctx.senderId,
        log: clog,
      });
      return draft.status === "posted";
    }
    clog.warn(`[agent-card] create-agent params were not a usable draft; falling back to the write card`);
  }

  const actionDesc = formatActionDescription(action["tool"] as string, params, targetValidation);

  // The pending-action signature is minted before the Spaces delivery target is
  // known. Verify it, then bind the trusted session agent to the card signature
  // so flow-action cannot be replayed with another org's app credentials.
  const pendingWriteAction = readPendingWriteAction(action);
  if (!pendingWriteAction) {
    throw new Error("Invalid pending write-action shape");
  }
  const agentSlug = ctx.agentSlug ?? "";
  const spacesAppId = ctx.spacesAppId ?? "";
  const cardAction = await mintWriteCardAction(pendingWriteAction, {
    agentSlug,
    spacesAppId,
    channelId: ctx.channelId,
    conversationId: ctx.conversationId,
  });

  // The rich `ticket` FlowUI component is only rendered by newer Spaces
  // backends; older deployments reject it. Track when we used it so a flow-
  // schema rejection can fall back to the generic approval card below.
  const { flow: cardFlow, usedRichCard } = await buildWriteApprovalCardFlow(
    cardAction,
    actionDesc,
    ctx.agentOrgId,
  );
  const writeFlow = withSpacesAppId(cardFlow, spacesAppId);

  // Any attachment is a SEPARATE post from the card. `/files/filesUpload`
  // (filesController.uploadFiles) has no flow handling at all — a `flow` field
  // sent with an upload is silently dropped, so the Approve/Decline card never
  // appears. Only `/chat/postMessage` renders a card, and its schema calls the
  // field `flow` (UpdateMessage uses `flowJSON` — different route, different
  // name).
  //
  // spaces-create-bulk-tickets deliberately posts NO file: the batch renders
  // inline in the approval card itself (formatActionDescription), same as
  // spaces-create-ticket. One message, one Approve button, nothing to open.
  if (action["tool"] === "spaces-memory-create" && params?.["content"]) {
    const memContent = params["content"] as string;
    const memDocType = (params["docType"] as string) ?? "fact";
    try {
      await postGeneratedMarkdownFile({
        channelId: ctx.channelId,
        conversationId: ctx.conversationId,
        ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
        userId: ctx.spacesAppUserId,
        bot: token,
        filename: `memory-${memDocType}-${Date.now()}.md`,
        markdown: memContent,
        summary: "",
      });
    } catch (err) {
      clog.warn("[webhook/result] memory attachment upload failed; posting approval card without attachment", {
        error: errMsg(err),
      });
    }
  }

  const postCard = (flow: unknown): Promise<unknown> =>
    spacesAppFetch("/chat/postMessage", {
      channelId: ctx.channelId,
      // Same empty-conversationId guard as the result post: an API/event-triggered
      // run has no thread, so posting the approval card with conversationId: ""
      // 400s in Spaces' channel-validation middleware and the card silently never
      // appears. Omit when empty → the card posts as a top-level channel message.
      ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
      flow,
      userId: ctx.spacesAppUserId,
    }, token);

  try {
    await postCard(writeFlow);
    return true;
  } catch (err) {
    // The rich `ticket` component isn't rendered by every deployed Spaces
    // backend; when it isn't, /chat/postMessage rejects the ENTIRE card with a
    // 400 "Invalid flowJSON" (unknown component discriminator) and the approval
    // never appears (prod 2026-08-24, arya-doctor spaces-create-ticket). Degrade
    // to the generic approve/decline card, which uses only universally-supported
    // component types and carries the identical signed action, so the write can
    // still be approved. ONLY a flow-schema 400 triggers this — any other error
    // (auth, channel validation, network) re-throws so the caller's skip/target
    // logic is unaffected. Once Spaces ships `ticket`, the rich card works again
    // with no code change.
    if (!usedRichCard || !isFlowSchemaRejection(err)) throw err;
    clog.warn(
      `[webhook/result] rich approval card rejected by Spaces flow schema; falling back to generic approval card tool=${cardAction.tool} channelId=${ctx.channelId} conversationId=${ctx.conversationId ?? ""}`,
    );
    await postCard(withSpacesAppId(buildWriteApprovalFlow(actionDesc, cardAction, { canContinue: !isAgentRunUser(cardAction.userId) }), spacesAppId));
    return true;
  }
}

// ── POST /webhook and /webhook/:agentSlug — receive events from Xyne Spaces ──

async function handleWebhook(req: Request, res: Response, clawUserToken?: string): Promise<void> {
  const traceId = createTraceId();
  const log = createLogger("webhook", traceId);
  const event = req.body as WebhookEvent;
  const { eventType, payload } = event;

  if (!RUN_EVENT_TYPES.includes(eventType)) {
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
  // agent's app token for this run.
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

  // Spaces sends only a fixed preview ("Sent a message") in cleanContent: the content is sealed. A mention
  // names its message instead, as the data plane's message-bound task does, so every path reads it.
  const userText = payload.messageId ? `Reply to message ${payload.messageId} in this conversation.` : payload.cleanContent?.trim();
  if (!userText) return;
  // The sender's device signature for the run this message starts (Spaces claw/runApproval.ts):
  // it names the conversation and this message. Never logged.
  const rawRunApproval = (payload as { clawRunApproval?: unknown }).clawRunApproval;
  const clawRunApproval = typeof rawRunApproval === "string" && payload.messageId ? rawRunApproval : undefined;
  const rawRunAgent = (payload as { clawRunAgent?: unknown }).clawRunAgent;
  const clawRunAgent = typeof rawRunAgent === "string" && rawRunAgent ? rawRunAgent : undefined;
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

  const { compactBeforeRun, explicitQueueOnly, taskCommand } = commandOutcome;
  const pendingGoalStart: PendingGoalStart | null = commandOutcome.pendingGoalStart;
  let task = commandOutcome.task;


  // For USER_MENTIONED: run as the mentioned user (their tools, their twin).
  const allMentionedIds = (payload as { mentionedUserIds?: string[] }).mentionedUserIds ?? [];
  const targetUserId = eventType === "USER_MENTIONED" && allMentionedIds.length > 0
    ? (await resolveClawUserIdForSpacesIdentity(
        allMentionedIds[0]!,
        payload.workspaceId,
      ).catch(() => undefined) ?? allMentionedIds[0]!)
    : clawSenderId;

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
        ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
        ...(clawRunApproval ? { runApproval: clawRunApproval } : {}),
        ...(clawRunAgent ? { spacesAgent: clawRunAgent } : {}),
        spacesUserId: payload.userId,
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


    // Each run acts as its own person: the sender, or a mentioned user for their twin.
    const dispatchRunForTarget = async (targetUserId: string, twinWorkspaceId: string | undefined): Promise<void> =>
      runAs(await userPrincipal(targetUserId, undefined), () => dispatchRunAsTarget(targetUserId, twinWorkspaceId));
    const dispatchRunAsTarget = async (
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

    // The run's agent as its bot (its app token, in the event's workspace).
    // null → no Spaces auth.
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
    void recordThreadUploads({
      conversationId: payload.conversationId,
      userId: targetUserId,
      orgId: agent.orgId ?? null,
      uploads: payload.attachments,
    });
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
          dispatchPayload,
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

    // The sender's device signature for this run, when they sent the message from the Spaces
    // dashboard (Spaces claw/runApproval.ts). It names the conversation and this message's id;
    // the data plane checks both, and that it is this run's user's, and builds the run's
    // instruction from the message itself (it ignores `task`). A twin run is for someone else, so
    // it never carries the sender's.
    const approval = runAsTwin
      ? undefined
      : BrowserRun.safeParse({
          deviceSignature: clawRunApproval,
          // With Spaces' word for which agent the message went to (claw/events.ts clawRunAgent).
          ...(clawRunApproval ? { signed: { message: payload.messageId, ...(clawRunAgent ? { spacesAgent: clawRunAgent } : {}) } } : {}),
        }).data;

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
        // The mention's token is kept under the run's id before the run starts, so its first
        // Spaces call already finds it.
        const runSessionId = clawUserToken ? crypto.randomUUID() : undefined;
        if (runSessionId) await rememberRunClawUserToken(runSessionId, clawUserToken);
        const started = await startRun(
          {
            body: { ...dispatchPayload, ...(runSessionId ? { sessionId: runSessionId } : {}) } as unknown as Record<string, unknown>,
            isInternalRun: true,
            wantsSse: false,
            ...(approval?.deviceSignature ? { browser: approval } : {}),
            ...(taskCommand ? { taskCommand } : {}),
            ...(payload.messageId ? { replyToMessage: payload.messageId } : {}),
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
      // no browser to sign again, so it sends the same signature, for the same message.
      if (approval?.deviceSignature) {
        sessionContext.runApproval = approval.deviceSignature;
        if (approval.signed && "message" in approval.signed) sessionContext.runMessage = approval.signed.message;
        if (clawRunAgent) sessionContext.spacesAgent = clawRunAgent;
      }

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
          runPayload: JSON.parse(JSON.stringify(dispatchPayload)),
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
      await postRunRefusal({
        refusal,
        agent: { slug: agent.slug, spacesAppId: agent.spacesAppId, spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
        retry: {
          userId: targetUserId,
          task,
          agentSlug: runAgentSlug,
          orgId: agent.orgId,
          conversationId: payload.conversationId,
          channelId: payload.channelId,
          eventType,
          ...(effectiveWorkspaceId ? { workspaceId: effectiveWorkspaceId } : {}),
          // What the sender's browser signs at the card (`message`): this message.
          ...(payload.messageId ? { message: payload.messageId } : {}),
          ...(resolvedParentProvider ? { provider: resolvedParentProvider } : {}),
        },
        spacesUserId: payload.userId,
        context: sessionContext,
      });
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
async function clearSpacesAgentProgress(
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
  // Any participant may stop the agent here: a writer of the thread sees its running runs.
  const p = currentPrincipal();
  if (p) await threadRuns(p, conversationId, targetAgentSlug);
  const runningRuns = (await agentRunRepository.listRunningByConversation(conversationId))
    .filter((run) => run.agentSlug === targetAgentSlug);
  const dropped = await clearQueue(conversationId, targetAgentSlug);
  await failQueuedAutomations(dropped, "stopped");
  const queued = dropped.length;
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
/**
 * Tell the sender in the thread why their mention didn't start. For want of their approval, the mention is
 * kept and the reply's button (the dashboard draws it from `clawApproval`) sets up their passkey or approves
 * the run, and starts it (lib/approval-retry.ts).
 */
async function postRunRefusal(a: {
  refusal: string;
  agent: { slug: string; spacesAppId?: string | null | undefined; spacesAppUserId: string; bot: BotRef };
  retry: ApprovalRetry;
  /** The sender's raw Spaces id: the button is theirs. */
  spacesUserId: string;
  context: SessionContext;
}): Promise<void> {
  const { refusal, agent, retry } = a;
  const approval = refusal === RUN_APPROVAL_REQUIRED;
  const token = approval
    ? await keepApprovalRetry(retry, a.context).catch((err) => {
        clog.warn("Failed to keep the mention for after approval", { error: errMsg(err) });
        return undefined;
      })
    : undefined;
  // Someone with a passkey only has to approve this run from a browser (the dashboard's
  // button then says "Approve and run"); someone without one sets it up first. Unknown (the
  // data plane didn't answer) reads as no passkey, which the button handles too.
  const passkey = approval ? await hasPasskey({ orgId: retry.orgId, userId: retry.userId }) : undefined;
  const text = /disabled/i.test(refusal)
    ? systemNote(`**${agent.slug}** is currently disabled — an admin can re-enable it in the agent dashboard.`)
    : approval
      ? systemNote(runApprovalNotice({ passkey: passkey === true, retry: !!token, settingsUrl: `${CONFIG.frontendUrl}v3/settings` }))
      : systemNote(`I couldn't start this request: ${refusal}`);
  await postAgentMessage(
    { spacesAppUserId: agent.spacesAppUserId, bot: agent.bot },
    {
      channelId: retry.channelId,
      conversationId: retry.conversationId,
      markdownText: text,
      metadata: {
        contentFormat: "markdown",
        ...(token
          ? {
              clawApproval: {
                retryToken: token,
                userId: a.spacesUserId,
                conversationId: retry.conversationId,
                // What the button signs: this message (Spaces' id, as the composer signed it),
                // for this agent (its Spaces app id: the data plane starts the run only for it).
                ...(retry.message ? { messageId: retry.message } : {}),
                ...(agent.spacesAppId ? { agent: agent.spacesAppId } : {}),
                ...(passkey ? { passkey: true } : {}),
              },
            }
          : {}),
      },
    },
  ).catch((err) => clog.warn("Failed to post dispatch-refusal notice", { error: errMsg(err) }));
}

const GOAL_NOT_CONTINUED = "**/goal stopped — the next turn could not start.** Send /goal again to go on.";

/** A queued mention whose approval ran out while it waited: its sender was asked in the thread again. */
class QueuedApprovalAsked extends Error {}

/** Queued automations that will never run: tell their callers, which wait for a result. */
export async function failQueuedAutomations(messages: readonly QueuedMessage[], error: string): Promise<void> {
  for (const m of messages) {
    if (m.resultForwardUrl) await forwardResult(m.resultForwardUrl, { status: "failed", error }, "");
  }
}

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
  // The agent's own run gets its own conversation, as when it starts at once: the thread's history is
  // the people's. The thread's id stays in the session context below, for the slot and the queue.
  const own = isAgentRunUser(msg.userId) ? retrySession(true, msg.conversationId) : undefined;
  const queuedContext: SessionContext = {
    mentionedUserId: botUserId,
    senderId: msg.userId,
    ...(msg.spacesUserId ? { senderSpacesUserId: msg.spacesUserId } : {}),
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
    // A click's approval names the click too, which a retry doesn't carry.
    ...(msg.runApproval && !msg.runCard
      ? { runApproval: msg.runApproval, runMessage: msg.runMessage ?? msg.eventId, ...(msg.spacesAgent ? { spacesAgent: msg.spacesAgent } : {}) }
      : {}),
  };
  const res = await runFor({
    ...(own ? { sessionId: own.sessionId } : {}),
    userId: msg.userId,
    task: msg.task,
    conversationId: own?.conversationId ?? msg.conversationId,
    agentSlug: msg.agentSlug,
    orgId: queuedOrgId,
    ...(workspaceId ? { workspaceId } : {}),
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
  }, {
    userId: msg.userId,
    ...(own && deskCanvasOf(msg.conversationId) ? { canvasConversationId: msg.conversationId } : {}),
    // The sender's approval for this message (it names the message, eventId, or the card it
    // clicked and the click); without it the data plane refuses the run, as it would have
    // refused the message itself.
    ...(msg.runApproval
      ? { browser: { deviceSignature: msg.runApproval, signed: { message: msg.runMessage ?? msg.eventId, ...(msg.runCard ? { card: msg.runCard } : {}), ...(msg.spacesAgent ? { spacesAgent: msg.spacesAgent } : {}) } } }
      : {}),
  });
  if (!res.ok) {
    // Their approval is short-lived, and this message waited: ask again in the thread. A card's click
    // can't be approved from there.
    if (res.error === RUN_APPROVAL_REQUIRED && msg.spacesUserId && !msg.runCard) {
      await postRunRefusal({
        refusal: res.error,
        agent: { slug: agentRow.slug, spacesAppId: agentRow.spacesAppId, spacesAppUserId: botUserId, bot },
        retry: {
          userId: msg.userId,
          task: msg.task,
          agentSlug: msg.agentSlug,
          orgId: queuedOrgId,
          conversationId: msg.conversationId,
          channelId: msg.channelId,
          eventType: msg.eventType,
          message: msg.runMessage ?? msg.eventId,
          ...(workspaceId ? { workspaceId } : {}),
        },
        spacesUserId: msg.spacesUserId,
        context: queuedContext,
      });
      throw new QueuedApprovalAsked(res.error);
    }
    throw new Error(`run for queued message failed with HTTP ${res.status}: ${res.error}`);
  }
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
    await runAs(await queuedPrincipal(next), () =>
      next.dispatchPayload && next.sessionContext ? redispatchStoredQueuedMessage(next) : redispatchQueuedMessage(next));
    // Hand the slot to the freshly re-dispatched run: bump the TTL so it owns
    // the conversation for a full window rather than inheriting the remaining
    // time from the run that just finished.
    await refreshSlot(conversationId, agentSlug, undefined, twinUserScopeId);
    clog.info(`[msg-queue] conv ${conversationId} agent ${agentSlug}${twinUserScopeId ? ` owner ${twinUserScopeId}` : ""}: dispatched queued eventId=${next.eventId}`);
    const remaining = await queueDepth(conversationId, agentSlug, twinUserScopeId);
    await refreshQueueNotice(noticeScope, remaining > 0 ? { kind: "queued", depth: remaining } : { kind: "drained" });
  } catch (err) {
    if (err instanceof QueuedApprovalAsked) {
      // Only this message waits for its sender: the next one goes on.
      clog.info(`[msg-queue] conv ${conversationId} agent ${agentSlug}: eventId=${next.eventId} asked for approval again`);
      return drainNextQueued(conversationId, agentSlug, token, twinUserScopeId);
    }
    clog.warn(`[msg-queue] conv ${conversationId} agent ${agentSlug}: redispatch failed, releasing slot: ${errMsg(err)}`);
    await releaseSlot(conversationId, agentSlug, token ?? undefined, twinUserScopeId);
    await failQueuedAutomations([next], errMsg(err));
    const target = next.resultForwardUrl ? null : await queueNoticeTargetFor(next);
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
  const dispatch: Record<string, unknown> = { ...(msg.dispatchPayload as Record<string, unknown>), traceId };
  const body = await runFor(dispatch, { userId: typeof dispatch["userId"] === "string" ? dispatch["userId"] : undefined });
  if (!body.ok) {
    throw new Error(`run for queued twin message failed conv=${msg.conversationId} owner=${msg.twinUserScopeId ?? "?"}: ${body.error}`);
  }
  const sessionContext = { ...(msg.sessionContext as unknown as SessionContext), traceId };
  await setSession(body.sessionId, sessionContext);
  if (sessionContext.channelDelivery) {
    const target = sessionContext.channelDelivery;
    await attachSlotSession(msg.conversationId, msg.agentSlug, body.sessionId).catch(() => {});
    const { rememberActiveRun } = await import("../surfaces/messaging/commands.js");
    await rememberActiveRun(target.connectedSurfaceId, target.chatId, { sessionId: body.sessionId, agentSlug: msg.agentSlug, startedAt: Date.now() });
    clog.info(`[msg-queue] redispatched queued ${target.channel} message sessionId=${body.sessionId} conv=${msg.conversationId}`);
    return;
  }
  await registerRunRecovery({
    rootSessionId: body.sessionId,
    maxRetries: CONFIG.runRecoveryMaxRetries,
    timeoutMs: CONFIG.runRecoveryTimeoutMs,
    retryBackoffMs: CONFIG.runRecoveryBackoffMs,
    dispatchPayload: dispatch as unknown as Parameters<typeof registerRunRecovery>[0]["dispatchPayload"],
    sessionContext,
  });
  clog.info(`[twin-queue] redispatched queued twin sessionId=${body.sessionId} conv=${msg.conversationId} owner=${msg.twinUserScopeId ?? "?"}`);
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
  const run = () => handleAutomationWebhookAs(req, res, pathAgentSlug, pathAgentOrgId, opts);
  const principal = await automationPrincipal(req.body as Record<string, unknown>, pathAgentSlug, pathAgentOrgId);
  // No principal: the payload is invalid or its person unknown to Spaces; the handler answers 400
  // before it touches a run or conversation.
  return principal ? runAs(principal, run) : run();
}

async function handleAutomationWebhookAs(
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
  // dispatch asks for it (an agent that sets allowWriteInReadOnlyJob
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
    // headlessBulk: this handler serves automations and external webhooks —
    // the per-agent automationProvider downgrade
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

  let runResult: StartRunResult;
  try {
    runResult = await runFor(
      {
        sessionId,
        agentSlug,
        orgId: agent.orgId,
        task,
        userId,
        ...(payload.userName ? { userName: payload.userName } : {}),
        ...(payload.userEmail ? { userEmail: payload.userEmail } : {}),
        eventType: "automation",
        // SDLC callers are callback-driven and only need the accepted session
        // id here. Without detached mode this request enters the SSE bridge,
        // whose event-consumption loop can delay flushing the outer webhook
        // response during event-heavy setup runs. The Spaces backend then
        // times out even though Claw continues successfully.
        ...(sdlcProfile ? { detached: true } : {}),
        callbackUrl: clawCallbackUrl,
        ...(resultToken ? { sessionToken: resultToken } : {}),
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
        ...(payload.workspaceId ? { workspaceId: payload.workspaceId } : {}),
        progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
      },
      // A desk canvas's run: its row binds the canvas (acl/policies/runtime.ts canvasRun), since an
      // agent's own run is moved to a conversation of its own above.
      { userId, ...(deskCanvasOf(payload.conversationId) ? { canvasConversationId: payload.conversationId! } : {}) },
    );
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
      // A retry of an agent's own run gets its new session's conversation; a desk canvas's, a
      // binding of its new session (run-recovery-worker.ts dispatchRetry).
      conversationId: agentOwned ? agentRunConversationId(runSessionId) : payload.conversationId ?? "",
      ...(agentOwned ? { agentOwned: true } : {}),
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

/**
 * Forward a finished run's result to a caller-supplied URL (Spaces auto-draft
 * callback / any automation forward). Best-effort, service-signed; matches the
 * autodraft-callback payload shape the Spaces side expects.
 */
export async function forwardResult(
  url: string,
  payload: {
    sessionId?: string;
    status?: string;
    error?: string;
    attachments?: OutgoingAttachment[];
    toolsUsed?: string[];
  },
  result: string,
): Promise<void> {
  // The Spaces automation RUN_AGENT executor (backend/src/automations/steps/
  // run-agent.step.ts) reads the forwarded `result` field, runs JSON.parse on it
  // (parseAgentJson) and validates the parsed object against the step's
  // outputSchema. Plain-text/markdown results must be wrapped as
  // `{"result":"<text>"}` so the executor still produces a parseable object and
  // downstream steps see `output.result = <text>`. Structured JSON output is
  // already a JSON object string, so wrapping it again double-encodes the
  // payload and breaks the schema check. We therefore forward JSON object
  // strings unchanged and only wrap plain text. Non-automation forward targets
  // (Spaces auto-draft) keep the raw text so they don't suddenly receive
  // escaped JSON.
  const isAutomationCallback = url.includes("/automations/claw-callback/");
  const resultField = isAutomationCallback ? coerceAutomationForwardResult(result) : result;
  const forwardToInternal = isInternalCallbackOrigin(url);
  // Origin only — the full URL can carry a secret path segment.
  const targetOrigin = (() => { try { return new URL(url).origin; } catch { return "(unparseable)"; } })();
  // A dropped forward means the automation upstream waits forever for a result
  // that will never arrive, so every non-delivery outcome here must be LOUD:
  // error-level, event-tagged for the log bridge, and counted as a metric —
  // not a warn that scrolls past.
  const forwardFailure = (outcome: string, detail: string): void => {
    clog.error(`[webhook/result] resultForward ${outcome} session=${payload.sessionId} origin=${targetOrigin} ${detail}`, {
      event: "result_forward_failed",
      sessionId: payload.sessionId,
      outcome,
      origin: targetOrigin,
      internal: forwardToInternal,
      automationCallback: isAutomationCallback,
    });
    clog.info([
      "[metric]",
      "name=result_forward",
      "kind=count",
      `outcome=${outcome}`,
      `internal=${forwardToInternal}`,
      `automation=${isAutomationCallback}`,
    ].join(" "));
  };
  if (!forwardToInternal && !isAllowedExternalCallbackUrl(url)) {
    forwardFailure("refused_origin", "target origin is neither internal nor an allowed external callback — result DROPPED");
    return;
  }
  const forwardBody = {
    sessionId: payload.sessionId,
    status: payload.status,
    result: resultField,
    ...(payload.error ? { error: payload.error } : {}),
    ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
    // What the run looked things up with, for an internal caller judging the result
    // (agent proactivity's check before posting).
    ...(forwardToInternal && payload.toolsUsed?.length ? { toolsUsed: payload.toolsUsed } : {}),
  };
  // A claw-auth target (a desk canvas's callback): the function its route calls, as the run (its
  // row's user and agent, the ones its token names).
  if (isOwnUrl(url)) {
    const run = payload.sessionId
      ? await prisma.agentRun.findUnique({ where: { sessionId: payload.sessionId }, select: { userId: true, agentSlug: true } }).catch((err: unknown) => {
          clog.error(`[webhook/result] run lookup failed session=${payload.sessionId}: ${errMsg(err)}`);
          return null;
        })
      : null;
    if (!payload.sessionId || !run) {
      forwardFailure("no_run", "a claw-auth target takes the run, and this result names none — result DROPPED");
      return;
    }
    try {
      const res = await postOwnCallback({ sessionId: payload.sessionId, userId: run.userId, agentSlug: run.agentSlug }, url, forwardBody, { timeoutMs: 60_000 });
      if (!res.ok) forwardFailure(`http_${res.status}`, "delivery rejected by claw-auth's own callback");
    } catch (err) {
      forwardFailure("in_process_error", errMsg(err));
    }
    return;
  }
  let deliveryUrl = url;
  if (forwardToInternal && CONFIG.spacesInternalUrl) {
    const publicSelfOrigins = [CONFIG.spacesBackendUrl, CONFIG.selfUrl]
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map((value) => { try { return new URL(value).origin; } catch { return null; } })
      .filter((value): value is string => value !== null);
    if (publicSelfOrigins.includes(targetOrigin)) {
      try {
        const target = new URL(url);
        // A shared public host's /claw paths are claw-auth's, called as functions above.
        const internal = new URL(CONFIG.spacesInternalUrl);
        target.protocol = internal.protocol;
        target.host = internal.host;
        deliveryUrl = target.toString();
        clog.info(`[webhook/result] resultForward rewrote public self origin to internal session=${payload.sessionId} origin=${targetOrigin} -> ${internal.origin}`);
      } catch {
        deliveryUrl = url;
      }
    }
  }
  try {
    const res = await callbackFetch(deliveryUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Our own services get a service assertion; external callback targets never do.
        ...(forwardToInternal ? internalServiceHeaders("POST", deliveryUrl) : {}),
      },
      body: JSON.stringify(forwardBody),
    }, { timeoutMs: 60_000 });
    if (!res.ok) {
      // 401/403 on an internal-classified target is the L-18 misconfiguration
      // signature (callback origin not in selfUrl/internalUrl/xyneClawUrl, or
      // key mismatch) — the detail names it so the fix is obvious from the log.
      const authHint = res.status === 401 || res.status === 403
        ? " (auth rejected — check the callback origin against SELF_URL/INTERNAL_URL/XYNE_CLAW_URL and the service keys)"
        : "";
      forwardFailure(`http_${res.status}`, `delivery rejected by target${authHint}`);
    }
  } catch (err) {
    forwardFailure("network_error", errMsg(err));
  }
}

// ── POST /webhook/result — callback from xyne-claw (MUST be before /:agentSlug) ──

/**
 * Persist the callback's base64 attachments as chat_attachments rows on an
 * assistant message (GCS upload + row per file) — mirrors what the run-stream
 * (interactive chat) persist does. Without this, files produced by headless
 * runs (automations) exist only as Spaces posts and the claw chat has
 * nothing to show.
 * Best-effort per file: one bad attachment never blocks the rest.
 */
async function persistCallbackAttachments(
  chatMessageId: string,
  uploaderUserId: string,
  attachments: Base64Attachment[] | undefined,
  conversationId: string | null | undefined,
): Promise<Array<{ id: string; originalFilename: string; mimeType: string }>> {
  return persistBase64ChatAttachments(chatMessageId, uploaderUserId, attachments, { conversationId });
}

/**
 * Auto-publish for /design and /dashboard runs delivered into Spaces threads: the thread
 * already holds the artifact file, so mint (or refresh) the conversation's
 * stable share link and post it — one click to the rendered design instead of
 * a download. Reuses the Studio share model: per (owner, conversation) row,
 * revocable from Studio, opaque-origin serving. Best-effort — a share failure
 * must never disturb the delivered result.
 */
async function ingestDeliveredFiles(
  ctx: SessionContext,
  runOwnerId: string,
  chatMessageId: string,
  created: Array<{ id: string; originalFilename: string; mimeType: string }>,
): Promise<DeliveredDesignShare> {
  if (!ctx.conversationId || !runOwnerId || created.length === 0) {
    return { designShareUrl: null, designShareId: null, liveArtifacts: [] };
  }
  return recordDeliveredArtifacts({
    conversationId: ctx.conversationId,
    userId: runOwnerId,
    orgId: ctx.agentOrgId ?? null,
    messageId: chatMessageId ?? null,
    task: ctx.task ?? null,
    attachments: created,
    allowDesignShare: ctx.responseMode === "conversation",
  });
}

const LIVE_ARTIFACT_WAIT_MS = 8000;

async function liveArtifactsForPost(
  pending: Promise<DeliveredLiveArtifact[]>,
  postedFileNames: readonly string[],
): Promise<DeliveredLiveArtifact[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<DeliveredLiveArtifact[]>((resolve) => {
    timer = setTimeout(() => resolve([]), LIVE_ARTIFACT_WAIT_MS);
  });
  try {
    const links = await Promise.race([pending, timeout]);
    const posted = new Set(postedFileNames);
    return links.filter((link) => posted.has(link.fileName));
  } finally {
    clearTimeout(timer);
  }
}

async function publishThreadArtifactShare(
  ctx: SessionContext,
  delivered: DeliveredDesignShare,
): Promise<void> {
  try {
    const command = deliveredDesignCommand(ctx.task);
    if (!command || !delivered.designShareUrl || !delivered.designShareId) return;
    if (ctx.responseMode !== "conversation" || !ctx.conversationId || !ctx.agentOrgId) return;
    const outcome = await publishDesignShareMessage(
      {
        channelId: ctx.channelId,
        conversationId: ctx.conversationId,
        spacesAppUserId: ctx.spacesAppUserId,
        bot: ctx.bot,
      },
      { id: delivered.designShareId, link: delivered.designShareUrl, command },
    );
    clog.info(`[webhook/result] design share link ${outcome} conv=${ctx.conversationId}`);
  } catch (err) {
    clog.warn(`[webhook/result] design share publish failed (non-fatal): ${errMsg(err)}`);
  }
}

router.post("/result", requireRuntime, requireResultToken((req) => (req.body as { sessionId?: string })?.sessionId), guard(session.RUN_SESSION_BODY), revealAnswerBody, async (req: Request, res: Response) => {
  // Acknowledge immediately (per-run token already verified by
  // requireResultToken middleware).
  res.json({ success: true });
  await handleRunResult(req.body as RunResultPayload);
});

/** A run's result, as /result takes it (its token checked against its session). */
export interface RunResultPayload {
  sessionId?: string;
  userId?: string;
  status?: string;
  result?: string;
  reasoning?: string;
  error?: string;
  toolsUsed?: string[];
  toolInvocations?: unknown;
  tokenUsage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  latency?: {
    totalMs?: number;
    llmTotalMs?: number;
    llmDecodeMs?: number;
    llmWaitMs?: number;
    llmTurns?: number;
    llmRetries?: number;
    firstTurnTtftMs?: number;
    tokensPerSec?: number;
    toolMs?: number;
    lastRetryReason?: string;
  };
  /** Run-level outcome of the citation-reflection pass. */
  citationReflection?: {
    outcome?: string;
    initialCited?: boolean;
    sourcesWereCiteable?: boolean;
    finalCited?: boolean;
    rounds?: number;
  };
  /** Per-LLM-call series, stored verbatim (shape owned by xyne-claw's llm-turn-stats.ts). */
  llmCalls?: unknown;
  attachments?: Base64Attachment[];
  pendingResponses?: Array<{ responseId: string; message: string }>;
  // Set when the worker called the suggest-goal tool. claw-auth renders a
  // one-click button below the agent's reply so the user can promote the
  // remaining work to a /goal autonomous loop. See start-goal handling in
  // flow-action.ts. Only present when the agent's config has
  // suggestGoal=true AND the tool was actually called this turn.
  pendingGoalSuggestion?: { condition: string; rationale: string };
  provider?: string;
  model?: string;
  localHarness?: {
    provider: string;
    harnessName: string;
    label: string;
    ownerName: string;
    deviceName?: string;
  };
  localHarnessUnreachable?: boolean;
  localHarnessProvider?: string;
  fastMode?: boolean;
  // Conversation identity claw ships on every callback (see
  // xyne-claw/src/routes/run.ts:1040-1046). Used by the conv-keyed
  // fallback below — needed because /goal refires (and other code paths
  // that re-dispatch /run) mint a fresh sessionId that claw-auth never
  // registered, so the per-sessionId lookup misses.
  conversationId?: string | null;
  agentSlug?: string | null;
  // Set by claw when a run delivered nothing user-visible AFTER a provider
  // fallback (429 / quota / empty completion). Lets the empty-result notice
  // below tell the user it was a provider capacity issue — with the safe
  // underlying detail (e.g. "HTTP 429 quota_exceeded") — instead of the
  // generic "I wasn't able to produce a response". See xyne-claw run.ts.
  // "no_output" is the other shape: the run reached the success path having
  // produced nothing at all — usually a turn that ended mid-thought without
  // writing. Reported so a blank answer is diagnosable instead of a mystery.
  emptyReason?: "provider_capacity" | "no_output";
  emptyReasonDetail?: string;
  // Digital Twin mention flow: the structured delivery produced by the
  // mandatory twin_deliver tool (react and/or reply, and where). Absent when
  // the model never delivered — claw-auth then stays silent (fail-closed).
  twinDelivery?: TwinDelivery;
  // Plan mode: set by claw's propose-plan terminal tool when a plan-mode
  // Turn 1 finishes. Renders the plan card in the thread (proposed → Approve
  // gate, or trivial → auto-execute Turn 2). Wire contract, never for twin.
  pendingPlan?: { title: string; desc?: string; document?: string; todos: Array<{ id: string; title: string }>; trivial: boolean };
  // Agent authoring: set by claw's propose-agent terminal tool. Renders the
  // `agent` artifact card (variant "draft", phase "pending") and awaits the
  // user's approval — nothing is created until they approve. A union because
  // the same card serves other agent surfaces (a read-only profile next).
  pendingAgentCard?:
    | { variant: "draft"; agent: DraftAgentSpec }
    | { variant: "profile"; slug?: string }
    // "which agents can do X?" — a stack of read-only cards, capped server-side.
    | { variant: "profile-list"; slugs: string[] }
    // "list all my agents" — counts only, with a link into the library.
    | { variant: "summary" };
  // Connector cards to post alongside the reply, so the user can connect
  // without leaving the conversation.
  pendingConnectorSuggestions?: PendingConnectorSuggestions;
  // AI provider cards the agent's suggest-providers call queued.
  pendingProviderSuggestions?: PendingProviderSuggestions;
  blockedConnectors?: string[];
}

/** A run's result (/result, after its ack): finalize, deliver, drain the conversation's queue. */
export async function handleRunResult(payload: RunResultPayload): Promise<void> {
  const sessionId = payload.sessionId ?? "";

  // Free the twin concurrency slot on ANY terminal callback (completed /
  // failed). Cheap no-op ZREM for non-twin sessions; the limiter's
  // TTL prune is the backstop when a callback never arrives.
  if (sessionId) void releaseTwinSlot(sessionId);

  // ── Mid-run message queue: this /result is the END of the active run for
  // this conversation. On EVERY exit path below (success, empty, failed, early
  // return, thrown error) the `finally` drains the next queued message or
  // releases the slot — UNLESS a /goal turn is continuing (goalContinues),
  // which keeps the slot so the loop owns the conversation across turns.
  let goalContinues = false;
  let experimentContinues = false;
  let skipQueueDrain = false;
  // Recovery continuations execute under fresh physical AgentRun ids, while
  // external callers (including SDLC Wiki) remain bound to the original
  // logical run id. Capture the root returned by recovery settlement and use
  // it only for the external callback identity.
  let externalCallbackSessionId = sessionId;
  let resultConversationId = payload.conversationId ?? "";
  let resultAgentSlug = payload.agentSlug ?? "";
  // Per-user twin FIFO scope for the finalizer's drain. MUST be declared at THIS
  // scope (not inside the try) so the approval-mode early return — the twin case —
  // still drains the right owner's queue in the finally. Empty for non-twin.
  let resultUserScope = "";
  let dedupReleaseConversationId = "";
  let dedupReleaseAgentSlug = "";
  try {
    if (sessionId && payload.status === "failed" && payload.error === "sse stream broken") {
      const existingRun = await agentRunRepository.findBySessionId(sessionId).catch(() => null);
      if (existingRun && existingRun.status !== "running") {
        clog.info(`[webhook/result] duplicate broken-SSE terminal for ${sessionId}; existing status=${existingRun.status}, skipping`);
        skipQueueDrain = true;
        return;
      }
    }

    let ctx = await resolveResultContext(sessionId);
    if (!ctx) {
      // Nothing of this run's to settle: never drain or release a queue the body named.
      resultConversationId = "";
      resultAgentSlug = "";
    }
    ctx = await ensureSessionContextOrg(ctx, sessionId);
    resultConversationId = ctx?.conversationId ?? resultConversationId;
    resultAgentSlug = ctx?.agentSlug ?? resultAgentSlug;
    // Twin runs are drained per-owner (mentionedUserId = the twin owner). Only
    // digital-twin uses a user-scoped queue; everything else stays unscoped.
    resultUserScope = ctx?.agentSlug === "digital-twin" ? (ctx?.mentionedUserId ?? "") : "";
    dedupReleaseConversationId = ctx?.conversationId ?? "";
    dedupReleaseAgentSlug = ctx?.agentSlug ?? "";

  // ── Digital Twin mention flow (approval) ───────────────────────────────────
  // The run delivered a STRUCTURED proposal via the mandatory twin_deliver tool.
  // Route it straight to the approve/decline DM — NONE of the conversation-reply
  // processing below (citations, memory-search footer, thread posting) runs, so
  // the user never sees process narration or tool footers. Fail-CLOSED: if the
  // model never delivered (no twinDelivery), the Twin wasn't confident enough to
  // speak, so we stay silent rather than posting anything.
  if (ctx?.responseMode === "approval" && payload.status === "completed") {
    await handleTwinApprovalResult(ctx, payload, sessionId);
    return;
  }

  // Digital Twin response-suffix. If the responding agent is `digital-twin`
  // and the *target user* (the person the Twin is acting as) has configured
  // a suffix string, append it to the result text below. This lets users add
  // their own disclaimer / signature without us inferring intent from the
  // LLM ("please add a footer" via prompt is unreliable; a deterministic
  // server-side append is what people actually want).
  if (ctx?.agentSlug === "digital-twin" && ctx.mentionedUserId && typeof payload.result === "string") {
    payload.result = await withTwinSuffix(ctx.mentionedUserId, payload.result);
  }

  // Per-agent citation toggle: `config.replyOptions.includeCitations === true`
  // OPTS IN to the "### Citations" section appended to the reply. Default is
  // false now — the citation block was noisy and not wanted by most agents.
  // Agents that explicitly want it (e.g. research agents) can re-enable it
  // via agent.config.replyOptions.includeCitations = true.
  let includeCitations = false;
  if (ctx?.agentSlug && ctx.agentOrgId) {
    try {
      const agentRow = await agentRepository.findBySlug(ctx.agentSlug, ctx.agentOrgId);
      const replyOpts = (agentRow?.config as { replyOptions?: { includeCitations?: boolean } } | undefined)?.replyOptions;
      if (replyOpts && replyOpts.includeCitations === true) includeCitations = true;
    } catch {
      // Non-fatal — fall back to default (no citations).
    }
  }

  const llmCitations = (payload as { llmCitations?: unknown }).llmCitations;

  let resultWithCitations = payload.status === "completed" && payload.result
    ? appendCitations(stripWorkingNote(payload.result), payload.toolInvocations, {
      baseUrl: CONFIG.spacesAppUrl,
      includeCitations,
      ...(ctx?.channelId ? { defaultChannelId: ctx.channelId } : {}),
    }, llmCitations)
    : payload.result ?? "";

  if (ctx?.replyPrefix && resultWithCitations.trim()) {
    // {provider}/{model} resolve from the RESULT, not from dispatch: a run that
    // fell back to another provider must not be labelled with the pin it
    // ignored, or the thread and the comparison report disagree.
    const prefix = ctx.replyPrefix
      .replace(/\{provider\}/g, typeof payload.provider === "string" && payload.provider ? payload.provider : "unknown")
      .replace(/\{model\}/g, typeof payload.model === "string" && payload.model ? ` · \`${payload.model}\`` : "");
    resultWithCitations = `${prefix}\n\n${resultWithCitations}`;
  }

  // Memory footer: count successful memory-search tool invocations for the run
  // and append a single italic line. Tool-based recall replaced prefetch-and-inject
  // — the agent now searches on demand, so the footer reflects calls, not facts.
  const memorySearchCount = Array.isArray(payload.toolInvocations)
    ? (payload.toolInvocations as Array<{ toolName?: string; isError?: boolean }>).filter(
        (inv) => inv.toolName === "memory-search" && inv.isError !== true,
      ).length
    : 0;
  // Not on a messenger: a footer line about the agent's own plumbing reads as
  // a bot talking, which is the opposite of what a chat there should feel like.
  if (payload.status === "completed" && resultWithCitations.trim() && memorySearchCount > 0 && !ctx?.channelDelivery) {
    const label = memorySearchCount === 1 ? "time" : "times";
    resultWithCitations = `${resultWithCitations.trimEnd()}\n\n_Searched agent memory ${memorySearchCount} ${label}._`;
  }

  // Pending write-action footer: a DETERMINISTIC, per-action-honest correction.
  // Write tools now live in child subagent palettes too, so a parent (or child)
  // can queue a signed write and then narrate as if it already ran. The write is
  // execution-gated (nothing runs until the approval card is approved), but two
  // things could still mislead the user: (1) the narration claims success, and
  // (2) the approval card is SKIPPED when the target channel isn't app-accessible
  // (see the loop below, which validates and `continue`s). Before that skip was
  // silent — the user saw "queued, approve it" and no card ever came.
  //
  // Fix: validate every queued write HERE, against the same target-validation the
  // card loop uses, and (a) stash the result so the loop reuses it — the footer
  // can never claim a card the loop then drops — and (b) split the footer into
  // "actually queued" vs "could NOT be queued (with reason)". A rejected action
  // is stated as a failure, so there is no silent "queued" exit. The warning
  // fires even on an empty result (seeding the message) because a dropped card
  // must always be surfaced.
  const pendingActionList = Array.isArray(
    (payload as { pendingActions?: Array<Record<string, unknown>> }).pendingActions,
  )
    ? (payload as { pendingActions: Array<Record<string, unknown>> }).pendingActions
    : [];
  const pendingActionValidation = new Map<
    Record<string, unknown>,
    { error: string | null; channelName?: string }
  >();
  if (ctx && payload.status === "completed" && pendingActionList.length > 0) {
    for (const action of pendingActionList) {
      const v = await pendingActionTargetValidation(action, ctx, ctx.bot).catch(
        () => ({ error: null as string | null }),
      );
      pendingActionValidation.set(action, v);
    }
    const toolOf = (a: Record<string, unknown>): string =>
      typeof a["tool"] === "string" && a["tool"].trim() ? a["tool"].trim() : "write action";
    const queued = pendingActionList.filter(
      (a) => !pendingActionValidation.get(a)?.error && !rendersAgentDraftCard(a, ctx),
    );
    const rejected = pendingActionList.filter((a) => pendingActionValidation.get(a)?.error);

    const lines: string[] = [];
    // Slack is told once its cards are posted (approveNote); a forwarded draft gets no cards.
    if (queued.length > 0 && !ctx.slackDelivery && (!ctx.resultForwardUrl || isAutomationCallback(ctx.resultForwardUrl))) {
      const names = [...new Set(queued.map(toolOf))].slice(0, 6).map((t) => `\`${t}\``);
      const noun = queued.length === 1 ? "action is" : "actions are";
      lines.push(
        `${queued.length} write ${noun} queued and awaiting your approval — nothing has run yet: ${names.join(", ")}. Approve the card${queued.length === 1 ? "" : "s"} to execute.`,
      );
    }
    for (const action of rejected) {
      const reason = pendingActionValidation.get(action)?.error ?? "target not accessible";
      lines.push(`\`${toolOf(action)}\` was NOT queued — nothing was created. ${reason}`);
    }
    if (lines.length > 0) {
      const body = lines.map((l) => `_${l}_`).join("\n\n");
      resultWithCitations = resultWithCitations.trim()
        ? `${resultWithCitations.trimEnd()}\n\n${body}`
        : body;
    }
  }

  // When an active /goal loop is running, prefix every turn's user-facing reply
  // with a turn counter for clarity. The goal's turnCount is still pre-increment
  // here (recordTurnAndDecide bumps it in the relooper hook below), so the turn
  // that JUST ran is turnCount + 1. Gated on non-empty result so it never
  // resurrects an empty turn past the empty-result handling further down, and
  // applied before finalize/persist/post so it shows everywhere consistently.
  if (payload.status === "completed" && resultWithCitations.trim() && ctx?.conversationId) {
    const goal = await activeGoalRepository
      .findActiveByConversation(ctx.conversationId)
      .catch(() => null);
    if (goal && isGoalTurn(goal, ctx.agentSlug)) {
      resultWithCitations = `**Goal · Turn ${goal.turnCount + 1}/${goal.maxTurns}**\n\n${resultWithCitations}`;
    }
  }

  const recoveryCallbackDisposition = await classifyRunRecoveryCallback(sessionId).catch((err) => {
    clog.warn(`[webhook/result] Failed to classify recovery callback session=${sessionId}:`, errMsg(err));
    return "untracked" as const;
  });
  if (recoveryCallbackDisposition === "stale") {
    clog.info(`[webhook/result] Ignoring callback from superseded or settled session=${sessionId}`);
    // The callback is superseded, but the PILL is not: this is the path a
    // /stop-cancelled run takes (reconcileStoppedRuns calls cancelRunRecovery
    // first, which marks the recovery state exhausted, so the run's own
    // terminal callback classifies as stale here). Dropping it silently left
    // the spinner showing the last tool label until its 10-minute TTL.
    if (USE_EPHEMERAL_PROGRESS) await clearSpacesAgentProgress(sessionId, ctx);
    return;
  }

  // A resumed attempt can finish without a deliverable response after its pod
  // is interrupted again. Defer settlement until the empty-result branch asks
  // recovery whether another bounded attempt will run; otherwise the generic
  // apology can be posted before the resumed answer.
  // Claw ends the run right after a question card, often before any text.
  const postedQuestion = (payload as { pendingQuestions?: Array<{ purpose?: string }> }).pendingQuestions?.some(
    (q) => q.purpose !== "follow_up_suggestions"
  );
  const emptyCompletedResult =
    !postedQuestion &&
    payload.status === "completed" &&
    !resultWithCitations.trim() &&
    !payload.attachments?.length &&
    !payload.pendingResponses?.length &&
    !payload.pendingGoalSuggestion &&
    !payload.twinDelivery &&
    !payload.pendingPlan &&
    !payload.pendingAgentCard &&
    !payload.pendingConnectorSuggestions &&
    !payload.pendingProviderSuggestions;
  // Do not replay every ordinary tool-only empty completion: a retry could
  // duplicate writes. This recovery path is only for an active continuation
  // created after a watchdog retry or graceful handoff.
  const deferCompletedRecoveryForEmptyResult =
    emptyCompletedResult && recoveryCallbackDisposition === "active_continuation";

  // Finalize the physical AgentRun record (fire-and-forget). An empty attempt
  // that recovery may retry is failed, not completed: marking it completed with
  // result="" makes anyAttemptDelivered() suppress the eventual terminal notice.
  if (sessionId) {
    const status = payload.status === "completed" && !deferCompletedRecoveryForEmptyResult
      ? "completed"
      : "failed";
    agentRunRepository.finalize(sessionId, {
      status,
      result: deferCompletedRecoveryForEmptyResult
        ? null
        : payload.result !== undefined
          ? resultWithCitations
          : null,
      error: deferCompletedRecoveryForEmptyResult ? "empty_result" : payload.error ?? null,
      ...(payload.provider !== undefined ? { provider: payload.provider } : {}),
      ...(payload.model !== undefined ? { model: payload.model } : {}),
      ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
      toolsUsed: payload.toolsUsed ?? [],
      ...clawMetricsFields(payload),
      ...(payload.fastMode !== undefined ? { fastMode: payload.fastMode === true } : {}),
    }).catch(() => {});
  }

  if (payload.status === "completed" && !deferCompletedRecoveryForEmptyResult) {
    const recoveryCompletion = await handleRunCompletion(sessionId, "completed").catch((err) => {
      clog.warn(`[webhook/result] Failed to mark ${sessionId} completed in run recovery:`, err instanceof Error ? err.message : err);
      return null;
    });
    externalCallbackSessionId = recoveryCompletion?.rootSessionId ?? sessionId;
    if (recoveryCompletion?.stale) {
      clog.info(`[webhook/result] Ignoring stale completed callback session=${sessionId} root=${externalCallbackSessionId}`);
      return;
    }
    if (ctx?.conversationId && ctx.agentSlug) {
      experimentContinues = await continueExperimentAfterResult(ctx.conversationId, sessionId, resultWithCitations).catch((err) => {
        clog.warn(`[experiment] continuation hook failed session=${sessionId}:`, errMsg(err));
        return false;
      });
    }
  }

  const isSessionLockedFailure = payload.status === "failed" && payload.error === "session_locked";
  if (isSessionLockedFailure) {
    // Lock contention is NOT a crash: no user-facing failure, no recovery
    // retries burned. handleRunCompletion (run-recovery) enqueues the run into
    // the mid-run FIFO itself when recovery state exists; when it doesn't
    // (webhook dispatches that never registered recovery), fall back to
    // enqueueing from the stored session ctx below.
    skipQueueDrain = true;
    const recoveryFailure = await handleRunCompletion(sessionId, "failed", "session_locked").catch((err) => {
      clog.warn(`[webhook/result] Failed to process ${sessionId} lock contention in run recovery:`, err instanceof Error ? err.message : err);
      return null;
    });
    let sessionLockRecovered = Boolean(
      recoveryFailure && !recoveryFailure.exhausted && recoveryFailure.terminalDrop !== true,
    );
    if (!recoveryFailure && ctx?.channelDelivery) {
      const { notifyChannelRunLocked } = await import("../surfaces/messaging/busy.js");
      await notifyChannelRunLocked(ctx.channelDelivery).catch((err) => {
        clog.warn(`[webhook/result] channel lock notice failed session=${sessionId}: ${errMsg(err)}`);
      });
      await deleteSession(sessionId);
      sessionLockRecovered = true;
    } else if (!recoveryFailure && ctx?.responseMode === "conversation" && ctx.conversationId && ctx.agentSlug) {
      const queuedMsg: QueuedMessage = {
        eventId: `lock:${sessionId || ctx.traceId || createTraceId()}`,
        conversationId: ctx.conversationId,
        channelId: ctx.channelId,
        ...(ctx.channelName ? { channelName: ctx.channelName } : {}),
        userId: ctx.senderId,
        ...(ctx.senderName ? { senderName: ctx.senderName } : {}),
        agentSlug: ctx.agentSlug,
        ...(ctx.agentOrgId ? { orgId: ctx.agentOrgId } : {}),
        ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
        task: ctx.task,
        // Claw's read-only tool gating keys on it: an automation must come back as one.
        eventType: ctx.resultForwardUrl ? "automation" : "APP_MENTIONED",
        ...(ctx.runApproval ? { runApproval: ctx.runApproval } : {}),
        ...(ctx.runMessage ? { runMessage: ctx.runMessage } : {}),
        ...(ctx.spacesAgent ? { spacesAgent: ctx.spacesAgent } : {}),
        ...(ctx.runMessage && ctx.senderSpacesUserId ? { spacesUserId: ctx.senderSpacesUserId } : {}),
        ...(ctx.resultForwardUrl ? { resultForwardUrl: ctx.resultForwardUrl } : {}),
        ...(ctx.resolveMentions ? { resolveMentions: ctx.resolveMentions } : {}),
        ts: Date.now(),
      };
      const enq = await enqueueMessage(queuedMsg);
      sessionLockRecovered = enq.enqueued || enq.deduped;
      clog.info(`[webhook/result] Session ${sessionId}: session locked; queued from session context enqueued=${enq.enqueued} deduped=${enq.deduped} full=${enq.full} pos=${enq.position}`);
    } else {
      clog.info(`[webhook/result] Session ${sessionId}: session locked; queued via run recovery without user-facing failure`);
    }
    if (!sessionLockRecovered) {
      // Recovery was absent/exhausted and the FIFO did not accept the run, so
      // this branch is terminal. Do not fail callbacks for deferred/requeued runs.
      let callback = ctx?.externalResultCallback;
      if (!ctx && sessionId) {
        const storedRun = await agentRunRepository.findBySessionId(sessionId).catch(() => null);
        const metadata = storedRun?.metadata as { externalResultCallback?: ExternalResultCallbackConfig } | null | undefined;
        callback = metadata?.externalResultCallback;
      }
      if (callback) {
        await sendStoredExternalResultCallback(callback, {
          sessionId,
          status: "failed",
          result: "",
          error: "session_locked",
        });
        await deleteSession(sessionId);
      }
    }
    // Release OUR busy marker so it doesn't leak for BUSY_TTL_MS (20m) and
    // stall the queue — but do NOT drainNextQueued here: that would instantly
    // re-dispatch the message we just enqueued into the still-held session
    // lock, whose new session_locked result re-enters this handler (live
    // ping-pong). The lock holder's own completion drains this queue.
    // MUST pass resultUserScope: a digital-twin slot is keyed
    // conv:digital-twin:<userId> (see twinScopedKey() in lib/twin-scope.ts). Releasing
    // without it targets the 2-part conv:digital-twin key, misses the real
    // 3-part marker, and the twin slot leaks for the full 20m TTL — every new
    // twin tag then queues behind a phantom "active run" (observed 2026-08-19).
    if (resultConversationId && resultAgentSlug) {
      await releaseSlot(resultConversationId, resultAgentSlug, undefined, resultUserScope || undefined).catch(() => {});
    }
    return;
  }

  if (payload.status === "failed" || payload.status === "cancelled") {
    const recoveryFailure = await handleRunCompletion(sessionId, "failed", payload.error ?? payload.status).catch((err) => {
      clog.warn(`[webhook/result] Failed to process ${sessionId} failure in run recovery:`, err instanceof Error ? err.message : err);
      return null;
    });

    externalCallbackSessionId = recoveryFailure?.rootSessionId ?? sessionId;

    if (recoveryFailure?.stale) {
      clog.info(`[webhook/result] Ignoring stale failed callback session=${sessionId} root=${externalCallbackSessionId}`);
      return;
    }

    if (recoveryFailure?.retried) {
      clog.info(`[webhook/result] Session ${sessionId}: retry queued (${recoveryFailure.retriesUsed}/${recoveryFailure.maxRetries})`);
      return;
    }
  }

  // External API callbacks are interposed by /run: claw only ever calls this
  // internal endpoint, and claw-auth performs the untrusted outbound delivery.
  // Prefer Redis context, with AgentRun.metadata as a durable fallback. A
  // recovery attempt may have sparse physical-run metadata, so fall back to
  // the logical recovery root as well.
  let externalResultCallback = ctx?.externalResultCallback;
  if (!ctx && sessionId) {
    for (const callbackSessionId of new Set([sessionId, externalCallbackSessionId])) {
      const storedRun = await agentRunRepository.findBySessionId(callbackSessionId).catch(() => null);
      const metadata = storedRun?.metadata as { externalResultCallback?: ExternalResultCallbackConfig } | null | undefined;
      externalResultCallback = metadata?.externalResultCallback;
      if (externalResultCallback) break;
    }
  }
  if (externalResultCallback) {
    // HITL for API/service-token runs: the external caller receives its result
    // via the callback, but a gated write (spaces-create-ticket, user-send-message,
    // ...) still needs a human to approve/decline. Those approval cards are only
    // posted on the normal channel path further below - which this branch returns
    // before reaching. When the run is bound to a Spaces channel (the service
    // token carried spaces:channels:post, so /run let channelId survive), post the
    // cards into that channel BEFORE we tear the session down. Implicitly gated by
    // ctx.channelId: headless runs with no bound channel skip this, exactly as before.
    const externalPendingActions = (payload as { pendingActions?: Array<Record<string, unknown>> }).pendingActions;
    const cbCtx = ctx;
    if (cbCtx?.channelId && cbCtx.bot && externalPendingActions?.length) {
      const cbAppToken = cbCtx.bot;
      let approvalCardsSent = 0;
      for (const action of externalPendingActions) {
        try {
          const targetValidation = await pendingActionTargetValidation(action, cbCtx, cbAppToken);
          if (targetValidation.error) {
            clog.info(`[webhook/result] external-callback skipped write approval card tool=${String(action["tool"] ?? "")}: ${targetValidation.error}`);
            continue;
          }
          await postWriteApprovalAction({ action, ctx: cbCtx, token: cbAppToken, targetValidation });
          approvalCardsSent += 1;
        } catch (err) {
          clog.warn(`[webhook/result] external-callback approval card failed tool=${String(action["tool"] ?? "")} sessionId=${sessionId}: ${errMsg(err)}`);
        }
      }
      clog.info(`[webhook/result] external-callback sent ${approvalCardsSent}/${externalPendingActions.length} write approval card(s) channelId=${cbCtx.channelId} sessionId=${sessionId}`);
    }
    await deleteSession(sessionId);
    await sendStoredExternalResultCallback(
      externalResultCallback,
      {
        sessionId: externalCallbackSessionId,
        status: payload.status ?? "failed",
        result: payload.result ?? "",
        ...(payload.error ? { error: payload.error } : {}),
      },
    );
    return;
  }

  // Slack runs are finalized above in the same ordering as external callbacks,
  // then delivered to the originating thread instead of a Spaces conversation.
  if (ctx?.slackDelivery) {
    await deleteSession(sessionId);
    // What the result already said was not queued has no card.
    const queued = pendingActionList.filter((a) => !pendingActionValidation.get(a)?.error);
    const approveNote = queued.length > 0 ? approvalCardsNote(await postSlackRunCards(queued, ctx), queued.length) : "";
    await deliverSlackResult({
      target: ctx.slackDelivery,
      status: payload.status ?? "failed",
      result: resultWithCitations,
      ...(approveNote ? { note: approveNote } : {}),
      ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
    }).catch((err) => {
      clog.warn(`[webhook/result] Slack delivery failed for session ${sessionId}: ${errMsg(err)}`);
    });
    return;
  }

  // Messaging-channel runs (WhatsApp, Telegram, …): same finalisation, then
  // the reply is queued to the account's outbox for the pod that owns it.
  if (ctx?.channelDelivery) {
    const channelTarget = ctx.channelDelivery;
    const channelUserId = ctx.targetUserId ?? ctx.mentionedUserId ?? "";
    const channelPendingActions = (payload as { pendingActions?: Array<Record<string, unknown>> }).pendingActions;
    await deleteSession(sessionId);
    // A run that produced nothing is not a success worth reporting as one.
    // Downgrading here rather than in claw keeps the change to this surface:
    // the person gets "couldn't complete — try again", which is both true and
    // actionable, instead of a blank or a shrug.
    if (payload.emptyReason === "no_output") {
      clog.warn(`[webhook/result] channel run produced no output session=${sessionId}`);
    }
    const channelStatus = payload.emptyReason === "no_output" ? "failed" : (payload.status ?? "failed");
    // Transcript row, same as the conversation path below — without it the
    // channel conversation shows only the person's side in Claw.
    if (resultWithCitations.trim() && channelUserId && ctx.conversationId && ctx.agentSlug && ctx.agentOrgId) {
      const parentId = await chatMessageRepository.latestMessageId(ctx.conversationId, ctx.agentSlug).catch(() => null);
      chatMessageRepository.create({
        conversationId: ctx.conversationId,
        agentSlug: ctx.agentSlug,
        userId: channelUserId,
        orgId: ctx.agentOrgId,
        ...(parentId ? { parentId } : {}),
        role: "assistant",
        content: resultWithCitations,
        status: channelStatus === "completed" ? "completed" : "failed",
        ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
      })
        .then((msg) => persistCallbackAttachments(msg.id, channelUserId, payload.attachments, ctx.conversationId))
        .catch((e) => clog.warn(`[webhook/result] failed to save channel assistant ChatMessage session=${sessionId}: ${errMsg(e)}`));
    }
    // A silent run (an /experiment checker) records its result but never
    // speaks in the chat — a verdict landing after the person's next message
    // would read as an answer to it.
    if (ctx.suppressThreadReply) {
      clog.info(`[webhook/result] silent channel run finished session=${sessionId}`);
      return;
    }
    await deliverChannelResult({
      target: channelTarget,
      status: channelStatus,
      result: resultWithCitations,
      ...(payload.attachments?.length ? { attachments: payload.attachments } : {}),
    }).catch((err) => {
      clog.warn(`[webhook/result] channel delivery failed for session ${sessionId}: ${errMsg(err)}`);
    });
    // Cards the run queued, translated for the messenger — after the reply,
    // so each lands under the text that explains it.
    if (channelUserId) {
      await deliverChannelRunCards({
        sessionId,
        ctx,
        target: channelTarget,
        userId: channelUserId,
        payload,
      }).catch((err) => {
        clog.warn(`[webhook/result] channel cards failed for session ${sessionId}: ${errMsg(err)}`);
      });
    }
    // A gated write needs a human even when the human is on WhatsApp. Queued
    // AFTER the reply so the card lands under the text that explains it.
    if (channelPendingActions?.length && channelUserId) {
      const { enqueueApprovalCards } = await import("../surfaces/messaging/approvals.js");
      await enqueueApprovalCards({
        target: channelTarget,
        userId: channelUserId,
        pendingActions: channelPendingActions,
        ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
        ...(ctx.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
        ...(ctx.agentId ? { clawAgentId: ctx.agentId } : {}),
        ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
      }).catch((err) => {
        clog.warn(`[webhook/result] channel approval cards failed for session ${sessionId}: ${errMsg(err)}`);
      });
    }
    // /goal in a chat: same relooper as a Spaces thread — judge the turn, then
    // end the loop or fire the next turn while this one still holds the slot.
    if (channelStatus === "completed" && resultWithCitations.trim() && ctx.conversationId && ctx.agentSlug && channelUserId) {
      try {
        const decision = await recordTurnAndDecide({
          conversationId: ctx.conversationId,
          agentSlug: ctx.agentSlug,
          lastTurnResult: resultWithCitations,
        });
        if (decision.kind === "terminated") {
          await enqueueOutbound(channelTarget.connectedSurfaceId, { kind: "text", chatId: channelTarget.chatId, text: decision.replyToUser });
          clog.info(`[goal] terminated for chat conv ${ctx.conversationId}: ${decision.reason}`);
        } else if (decision.kind === "continue") {
          const { dispatchGoalTurn } = await import("../surfaces/messaging/busy.js");
          const next = await dispatchGoalTurn({
            target: channelTarget,
            userId: channelUserId,
            agentSlug: ctx.agentSlug,
            turn: decision.nextTurn,
            idempotencyKey: `goal-${sessionId}`,
          }).catch((err: unknown) => {
            clog.warn(`[goal] chat turn failed to start: ${errMsg(err)}`);
            return null;
          });
          if (next) {
            goalContinues = true;
            clog.info(`[goal] continuing for chat conv ${ctx.conversationId} session=${next}`);
          } else {
            await activeGoalRepository.terminate(ctx.conversationId, "failed", "next_turn_not_started");
            await enqueueOutbound(channelTarget.connectedSurfaceId, { kind: "text", chatId: channelTarget.chatId, text: GOAL_NOT_CONTINUED });
          }
        }
      } catch (err) {
        clog.warn(`[goal] chat relooper hook errored — leaving goal in current state: ${errMsg(err)}`);
      }
    }
    return;
  }

  // The run is over and will NOT continue: every path that re-dispatches or
  // re-queues (handoff, broken-SSE retry, session_locked, recovery retry) has
  // already returned above. Settle the plan card here, so it covers a failed or
  // cancelled run too — those are exactly the ones that die mid-step.
  await reconcileStalePlanTodos(
    sessionId,
    ctx?.conversationId ?? payload.conversationId ?? null,
    ctx?.agentSlug ?? payload.agentSlug ?? null,
  ).catch((err) =>
    clog.warn(
      "[webhook/result] plan todo reconcile failed (non-fatal):",
      err instanceof Error ? err.message : err,
    ),
  );

  if (payload.status !== "completed") {
    // Failed / cancelled / interrupted runs clear the pill too. The clear
    // further down lives inside the completed branch, so without this every
    // non-happy terminal state left the spinner running.
    if (USE_EPHEMERAL_PROGRESS) await clearSpacesAgentProgress(sessionId, ctx);
    // Result-forward callers (Spaces auto-draft / automations) get the failure
    // via their callback and return BEFORE the bot-mention surfacing below —
    // they want the callback, not a message posted into a thread.
    if (ctx?.resultForwardUrl) {
      // Automation capacity failure: schedule a SILENT auto-retry before
      // forwarding, so an over-capacity model self-heals overnight instead of
      // the user finding it undone hours later. The retry is a fresh dispatch
      // carrying the same resultForwardUrl, so its eventual success forwards on.
      await scheduleCapacityRetryIfNeeded(ctx, payload, false).catch(() => false);
      await forwardResult(ctx.resultForwardUrl, { sessionId, status: "failed", ...(payload.error ? { error: payload.error } : {}) }, "");
      return;
    }

    // Track whether the failure was surfaced to the user by ANY branch below
    // (chain escalation message, capacity auto-retry card). If none fires, we
    // post a generic notice before returning — a failed run must never leave
    // the thread silent (prod 2026-06-11: an always-on agent's copilot-quota
    // 429 failed with no chain, so the user saw nothing and asked "why no
    // reply"). Cancellations are intentional and stay silent.
    let failureSurfaced = false;
    const rawErr = String(payload.error ?? "");
    // SHUTDOWN_DRAIN-prefixed failures are pod-restart kills (claw's drain
    // deadline aborted the run — see cancelActiveRunsForDrain). The recovery
    // worker refires these, so NOTHING below should treat them as agent
    // failures: no chain escalation, no failure-investigation dispatch, no
    // "internal error" notice. If the refire also dies it fails with a normal
    // (unprefixed) error and the full failure path runs then — the thread is
    // never permanently silent.
    const isShutdownDrain = /^SHUTDOWN_DRAIN:/.test(rawErr);
    // ── Handle failure chain if configured ──
    if (payload.status === "failed" && !isShutdownDrain && ctx?.agentSlug && ctx.agentOrgId) {
      try {
        const agentRow = await agentRepository.findBySlug(ctx.agentSlug, ctx.agentOrgId);

        // Check user-level chain config first, fall back to global agent config
        const userChainRow = ctx.agentOrgId
          ? await userAgentConfigRepository.findByUserAndAgent(ctx.senderId, ctx.agentOrgId, ctx.agentSlug)
          : null;
        const chain = userChainRow?.chainConfig
          ? parseChainConfig({ chain: userChainRow.chainConfig } as Record<string, unknown>)
          : parseChainConfig(agentRow?.config as Record<string, unknown> | null);

        if (chain?.onFailure?.escalate) {
          const token = ctx.bot;
          await postAgentMessage(
            { spacesAppUserId: ctx.spacesAppUserId, bot: token },
            {
              channelId: ctx.channelId,
              conversationId: ctx.conversationId,
              markdownText: `**Agent chain escalation**: \`${ctx.agentSlug}\` failed. ${friendlyRunError(payload.error)} Manual intervention needed.`,
              metadata: { contentFormat: "markdown" },
            }
          ).catch(() => {});
          failureSurfaced = true;
        }

        if (chain?.onFailure?.triggerAgent) {
          const failureTask = `The agent "${ctx.agentSlug}" failed with error: ${payload.error ?? "unknown"}. Original task was: ${ctx.task}. Please investigate and resolve.`;
          const failureAgentRow = await agentRepository.findBySlug(chain.onFailure.triggerAgent, ctx.agentOrgId);
          const failureOrgId = failureAgentRow?.orgId ?? ctx.agentOrgId;
          const run = await runFor({
            userId: ctx.senderId,
            task: failureTask,
            agentSlug: chain.onFailure.triggerAgent,
            orgId: failureOrgId,
            channelId: ctx.channelId,
            callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
            progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
          }, { userId: ctx.senderId });
          if (!run.ok) { clog.error(`[webhook/result] Failure chain trigger HTTP ${run.status}`); return; }
          const failureBot: BotRef | undefined = failureAgentRow ? { clawAgentId: failureAgentRow.id, workspaceId: ctx.workspaceId ?? null } : undefined;
          const failureBotUserId = failureBot ? await botUserIdFor(failureBot) : "";
          if (failureAgentRow && failureBot && failureBotUserId) {
            const failureContext: SessionContext = {
              mentionedUserId: failureBotUserId,
              senderId: ctx.senderId,
              senderName: ctx.senderName,
              channelId: ctx.channelId,
              channelName: ctx.channelName,
              conversationId: ctx.conversationId,
              task: ctx.task,
              agentId: failureAgentRow.id,
              agentOrgId: failureAgentRow.orgId ?? null,
              agentSlug: chain.onFailure.triggerAgent,
              responseMode: "conversation",
              bot: failureBot,
              spacesAppId: failureAgentRow.spacesAppId ?? "",
              spacesAppUserId: failureBotUserId,
              ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
              chainDepth: (ctx.chainDepth ?? 0) + 1,
              // Thread workflow identity through failure chains so the next
              // agent in the chain can re-resolve the same workflow binding
              // and continue from where this one failed.
              rootAgentSlug: ctx.rootAgentSlug ?? ctx.agentSlug,
              ...(ctx.workflowId ? { workflowId: ctx.workflowId } : {}),
            };
            await setSession(run.sessionId, failureContext);
            const failureDispatchPayload = {
              userId: ctx.senderId,
              task: failureTask,
              conversationId: ctx.conversationId,
              agentSlug: chain.onFailure.triggerAgent,
              orgId: failureAgentRow.orgId,
              eventType: "APP_MENTIONED",
              traceId: ctx.traceId ?? run.sessionId,
              callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
              progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
              channelId: ctx.channelId,
            };
            await registerRunRecovery({
              rootSessionId: run.sessionId,
              maxRetries: CONFIG.runRecoveryMaxRetries,
              timeoutMs: CONFIG.runRecoveryTimeoutMs,
              retryBackoffMs: CONFIG.runRecoveryBackoffMs,
              dispatchPayload: failureDispatchPayload,
              sessionContext: failureContext,
            });
          }
          clog.info(`[webhook/result] Failure chain: ${ctx.agentSlug} → ${chain.onFailure.triggerAgent}`);
        }
      } catch (chainErr) {
        clog.error("[webhook/result] Failure chain error (non-fatal):", chainErr);
      }
    }

    // Capacity auto-retry (interactive): a "wait for the same model to come
    // back" card when nothing above has already surfaced the failure.
    // Shutdown drains are pod restarts, not capacity — run-recovery refires them.
    if (!failureSurfaced && !isShutdownDrain && ctx) {
      const scheduled = await scheduleCapacityRetryIfNeeded(ctx, payload, true).catch(() => false);
      if (scheduled) failureSurfaced = true;
    }

    // Safety net: a failed run that nothing above surfaced must still tell the
    // user — otherwise the thread goes silent and looks like the agent ignored
    // the mention. Only for conversation-mode failures with a thread to post
    // to; cancellations and approval-mode runs stay silent by design.
    // A dropped SSE stream ("…ended without a done frame") is a TRANSIENT
    // transport flake — claw-auth retries the dispatch automatically and the
    // retry almost always completes and posts the real reply. Surfacing a
    // failure notice for it shows the user a spurious "internal error" next to
    // the actual answer (race-dependent). Skip the notice for this specific
    // transient; genuine agent failures carry a different error string. If BOTH
    // attempts drop the stream (rare) the thread stays silent — acceptable vs a
    // spurious error on normal runs.
    const isTransientSseDrop = /SSE stream ended without a done frame/i.test(rawErr);
    if (
      payload.status === "failed" &&
      !failureSurfaced &&
      !isTransientSseDrop &&
      !isShutdownDrain &&
      ctx?.conversationId &&
      ctx?.channelId &&
      ctx.responseMode === "conversation"
    ) {
      const isQuota = /\b429\b|quota|rate.?limit|exceeded|out of credit/i.test(rawErr);
      const refused = modelRefusalNotice(rawErr);
      const harnessLabel = payload.localHarnessProvider === "codex-cli" ? "Codex CLI" : "Claude Code";
      const notice = payload.localHarnessUnreachable
        ? `I couldn't reach **${harnessLabel}** on your machine, and running this on Xyne's servers instead didn't start either. Open the Xyne desktop app (or turn off the local harness for this agent) and try again.`
        : refused
          ? refused
        : isQuota
          ? "I couldn't respond — the provider configured for this agent is out of quota / rate-limited right now. Please retry shortly, or switch the agent's provider in its settings."
          : "I couldn't complete this request due to an internal error. Please try again.";
      await postAgentMessage(
        { spacesAppUserId: ctx.spacesAppUserId, bot: ctx.bot },
        {
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          markdownText: notice,
          metadata: { contentFormat: "markdown" },
        }
      ).catch((err) =>
        clog.warn("[webhook/result] failed to post failure notice:", err instanceof Error ? err.message : err),
      );
      clog.info(`[webhook/result] posted generic failure notice for conv ${ctx.conversationId} (quota=${isQuota})`);
    }

    return;
  }

  if (!ctx) {
    clog.warn(`[webhook/result] No session context for ${sessionId}`);
    return;
  }

  const log = createLogger("webhook/result", ctx.traceId ?? sessionId.slice(0, 8));
  log.info(`status=${payload.status}, resultLength=${resultWithCitations.length}`);

  // The assistant transcript row must be owned by the RUN OWNER — the mentioned
  // user for a twin USER_MENTIONED run — so it lines up with the AgentRun and
  // the `user` ChatMessage (both persisted under targetUserId by run.ts). Using
  // ctx.senderId here mis-tagged the reply to the SENDER: the owner then can't
  // see their own twin reply (per-user read ACL filters it out) while the
  // sender saw it in their history. Fall back to the responseMode-derived owner
  // for sessions created before this field existed / non-twin flows.
  const runOwnerId = ctx.targetUserId ?? (ctx.responseMode === "approval" ? ctx.mentionedUserId : ctx.senderId);

  // Live tap: tell v3 viewers the turn finished so they refetch the canonical
  // transcript (assistant text + paired tool calls) from Postgres. The assistant
  // ChatMessage save below is fire-and-forget, so the client refetches with a
  // short retry rather than trusting this event's timing. Conversation mode only
  // — approval/digital-twin have no v3 live surface.
  if (CONFIG.liveToolCallsEnabled && ctx.responseMode === "conversation" && ctx.conversationId) {
    publishLiveEvent(ctx.conversationId, {
      type: "done",
      conversationId: ctx.conversationId,
      agentSlug: ctx.agentSlug,
      userId: ctx.senderId,
      status: typeof payload.status === "string" ? payload.status : "completed",
      ts: Date.now(),
    });
  }

  // Result-forward branch (Spaces auto-draft / automations): this run was
  // triggered with a forward URL, not a real mention. Persist the assistant
  // message (Claw UI + Reasoning) exactly as the normal path does, then POST the
  // result to the caller instead of posting a bot DM. No placeholder was posted
  // (suppressed at dispatch), so nothing to clean up.
  if (ctx.resultForwardUrl) {
    if (resultWithCitations.trim() && ctx.conversationId && ctx.agentSlug && ctx.agentOrgId) {
      const parentId = await chatMessageRepository.latestMessageId(ctx.conversationId, ctx.agentSlug).catch(() => null);
      chatMessageRepository.create({
        conversationId: ctx.conversationId,
        agentSlug: ctx.agentSlug,
        userId: runOwnerId,
        orgId: ctx.agentOrgId,
        ...(parentId ? { parentId } : {}),
        role: "assistant",
        content: resultWithCitations,
        status: "completed",
        ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
      })
        // Files the agent produced must land in chat_attachments too — the
        // run-stream (interactive chat) path persists them, but this branch
        // silently dropped them, so pipeline/automation runs never showed
        // their reports as attachments.
        .then(async (msg) => ({ msg, created: await persistCallbackAttachments(msg.id, runOwnerId, payload.attachments, ctx.conversationId) }))
        .then(async ({ msg, created }) => {
          const delivered = await ingestDeliveredFiles(ctx, runOwnerId, msg.id, created);
          await publishThreadArtifactShare(ctx, delivered);
        })
        .catch((e) => log.warn("Failed to save assistant ChatMessage", { error: errMsg(e) }));
    }
    // Automation reply: resolve the agent's plain `@Name` mentions into
    // clickable/notifying Spaces mentions before forwarding, so the
    // downstream REPLY_ON_MESSAGE posts a real tag rather than dead text.
    // No human session exists here, so we search with the agent's bot token
    // (ctx.bot). Fail-open: any error forwards the raw text unchanged.
    // Verify-Responses / copilot agents deliver their turn via `pendingResponses`
    // (often with a placeholder/empty result.text). The channel-post path posts
    // pendingResponses INSTEAD of result.text (line ~3044); the forward branch must
    // do the same, or the automation ships the placeholder and the real reply never
    // reaches the caller — the "only the first/placeholder message came" bug.
    // Prefer the combined pendingResponses when present; else the result text.
    let forwardText = payload.pendingResponses?.length
      ? payload.pendingResponses.map((pr) => pr.message).join("\n\n")
      : resultWithCitations;
    // DIAG: confirm whether mention resolution is even attempted for this forward.
    // If skipped, the @email stays raw — and the per-email byEmail logs won't fire.
    log.info(`[webhook/result] mention-resolve gate: resolveMentions=${!!ctx.resolveMentions} bot=${!!ctx.bot} hasText=${!!forwardText.trim()} pending=${payload.pendingResponses?.length ?? 0} usedPending=${!resultWithCitations.trim() && !!forwardText.trim()} sessionId=${sessionId}`);
    if (ctx.resolveMentions && ctx.bot && forwardText.trim()) {
      try {
        // Looked up as the agent in its workspace.
        const wsId = ctx.workspaceId ?? ctx.bot.workspaceId
          ?? (ctx.spacesAppUserId ? await getSpacesUserWorkspaceId(ctx.spacesAppUserId) : null);
        const resolved = wsId
          ? await resolveUnboundMentions(forwardText, buildSpacesMentionLookups({ clawAgentId: ctx.bot.clawAgentId, workspaceId: wsId }))
          : forwardText;
        forwardText = expandSpacesMentions(resolved);
      } catch (err) {
        log.warn(`mention resolution failed — forwarding raw text: ${errMsg(err)}`);
      }
    }
    // Capacity failure shaped as an EMPTY completed result: schedule the same
    // silent retry as the failed path before forwarding, so the automation
    // self-heals instead of its caller receiving a blank and nobody retrying.
    if (payload.emptyReason === "provider_capacity" && !forwardText.trim()) {
      await scheduleCapacityRetryIfNeeded(ctx, payload, false).catch(() => false);
    }
    await forwardResult(ctx.resultForwardUrl, payload, forwardText);
    if (ctx.bot && isAutomationCallback(ctx.resultForwardUrl)) await postRunApprovalCards((payload as { pendingActions?: unknown }).pendingActions, ctx, ctx.bot);
    return;
  }

  // Safety net: a headless/automation run has no Spaces channel to reply in
  // (channelId + conversationId both empty). If we somehow got here without a
  // resultForwardUrl (e.g. an old in-flight run dispatched before the recovery
  // ctx carried it), the channel-post path below would call /chat/postMessage
  // with channelId="" → Spaces 400 "Validation error" → "Failed to send result"
  // → run-recovery retries the whole LLM run pointlessly. Bail cleanly instead.
  if (ctx.responseMode === "conversation" && !ctx.channelId && !ctx.conversationId) {
    log.warn(`No channel and no resultForwardUrl for ${sessionId} — nowhere to deliver; skipping channel post (no retry).`);
    await deleteSession(sessionId);
    return;
  }

  // Clear the ephemeral agent progress signal — dashboard drops the spinner.
  // Only fires in the ephemeral path; the placeholder path clears naturally
  // when we edit the placeholder message with the final result below.
  // Same deliverability guard as the per-tool push in /progress: twin runs and
  // claw-only conversations (no Spaces channelId) never posted a spinner, so
  // clearing would only add another guaranteed-4xx call.
  if (USE_EPHEMERAL_PROGRESS) {
    void clearSpacesAgentProgress(sessionId, ctx);
  }

  let deliveredLiveArtifacts: Promise<DeliveredLiveArtifact[]> = Promise.resolve([]);
  let persistedFiles: Promise<PersistedFile[]> = Promise.resolve([]);
  // Persist the assistant response as a ChatMessage (transcript) — fire-and-forget
  if (resultWithCitations.trim() && ctx.conversationId && ctx.agentSlug && ctx.agentOrgId) {
    // Same chaining as the forward branch above — keeps the tree linear so a
    // follow-up in chat resumes THIS run's pi session instead of branching.
    const parentId = await chatMessageRepository.latestMessageId(ctx.conversationId, ctx.agentSlug).catch(() => null);
    const saved = chatMessageRepository.create({
      conversationId: ctx.conversationId,
      agentSlug: ctx.agentSlug,
      userId: runOwnerId,
      orgId: ctx.agentOrgId,
      ...(parentId ? { parentId } : {}),
      role: "assistant",
      content: resultWithCitations,
      status: "completed",
      ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
    })
      // Same as the forward branch: keep agent-produced files on the
      // transcript row (Spaces gets them as posted files, but the claw chat
      // UI reads chat_attachments).
      .then(async (msg) => ({ msg, created: await persistCallbackAttachments(msg.id, runOwnerId, payload.attachments, ctx.conversationId) }));
    persistedFiles = saved.then(
      ({ created }) => created,
      () => [],
    );
    const delivered = saved.then(({ msg, created }) => ingestDeliveredFiles(ctx, runOwnerId, msg.id, created));
    deliveredLiveArtifacts = delivered.then(
      (result) => result.liveArtifacts,
      () => [],
    );
    void delivered
      .then((result) => publishThreadArtifactShare(ctx, result))
      .catch((e) => log.warn("Failed to save assistant ChatMessage", { error: errMsg(e) }));
  }

  // ── Plan mode Turn 1: post the plan card and short-circuit ──
  // claw's propose-plan terminal tool ends the turn with an EMPTY result plus a
  // `pendingPlan`. Handle it HERE — BEFORE the empty-result "Sorry" notice below
  // (which would otherwise fire and return) and before the normal text-posting
  // path (which would run heavy citation/mention logic and could post an empty
  // message). NEVER for twin (responseMode "approval"); requires the run to have
  // been dispatched in plan mode (ctx.mode === "plan"). Fail-open. Short-circuits
  // with `return` so nothing else posts. The session is intentionally NOT deleted
  // — it stays alive (carrying planMessageId) so flow-action.ts's plan-approval
  // branch can read it when the user approves (non-trivial), and so Turn 2's
  // todo-write updates the SAME card (trivial + on approval).
  const pendingPlan = payload.pendingPlan;
  if (
    pendingPlan &&
    pendingPlan.todos?.length &&
    ctx.responseMode === "conversation" &&
    ctx.mode === "plan"
  ) {
    const token = ctx.bot;
    try {
      const planTodos = pendingPlan.todos; // [{ id, title }]
      const trivial = pendingPlan.trivial === true;
      const phase = trivial ? "executing" : "proposed";
      // Trivial plans auto-approve now — stamp the decision time ONCE and reuse it
      // for the initial executing card AND the durable exec meta, so Turn 2's live
      // renders keep the same "Auto-approved · <time>" footer. (Ignored for the
      // proposed path — a rejected/approved time is stamped later at decision.)
      const planApprovedAt = new Date().toISOString();

      // Bug 5+4: persist the plan as an assistant transcript row (chat_messages).
      // The interactive card only exists in Spaces; the claw chat reads
      // chat_messages and renders assistant content as MARKDOWN, so without this
      // the plan turn shows NOTHING under the user's query and the next turn's
      // user row (a second consecutive user message) groups as a sibling BRANCH
      // instead of chaining linearly. A markdown summary row fixes both, and the
      // run's tool calls pair to it by chronology so they render too.
      if (ctx.conversationId && ctx.agentSlug && ctx.agentOrgId) {
        try {
          const numbered = planTodos.map((t, i) => `${i + 1}. ${t.title}`).join("\n");
          const summary = trivial
            ? `**📋 Plan — auto-approved**\n\n${numbered}\n\n_Trivial request — running it now._`
            : `**📋 Proposed a plan**\n\n${numbered}\n\n_Review and approve it to start._`;
          const parentId = await chatMessageRepository
            .latestMessageId(ctx.conversationId, ctx.agentSlug)
            .catch(() => null);
          await chatMessageRepository.create({
            conversationId: ctx.conversationId,
            agentSlug: ctx.agentSlug,
            userId: runOwnerId,
            orgId: ctx.agentOrgId,
            ...(parentId ? { parentId } : {}),
            role: "assistant",
            content: summary,
            status: "completed",
            ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
          });
        } catch (e) {
          log.warn("Failed to persist plan assistant transcript row (non-fatal)", {
            error: errMsg(e),
          });
        }
      }

      // Bug 8: a prior proposed card in this thread is now stale (the agent
      // re-planned). Grey it out + disable its Approve button so a superseded
      // plan can't be run. Best-effort; the new card posts regardless.
      if (ctx.conversationId && ctx.agentSlug) {
        // Redis is the fast path; the durable binding is what still finds a
        // proposal older than the 24h TTL — without it an ancient card would
        // stay tappable (and, now that approval survives, actually runnable)
        // after the agent has already re-planned.
        const prevBinding = await findProposedPlanBinding(ctx.conversationId, ctx.agentSlug).catch(() => null);
        const prevBindingData = prevBinding ? readPlanBindingData(prevBinding) : null;
        const prevCard =
          (await getActivePlanCard(ctx.conversationId, ctx.agentSlug).catch(() => null)) ??
          (prevBinding?.messageId && prevBindingData
            ? {
                messageId: prevBinding.messageId,
                todos: prevBindingData.todos,
                ...(prevBindingData.title ? { title: prevBindingData.title } : {}),
                ...(prevBindingData.desc ? { desc: prevBindingData.desc } : {}),
                ...(prevBindingData.document ? { document: prevBindingData.document } : {}),
              }
            : null);
        if (prevCard?.messageId) {
          try {
            const supersededFlow = withSpacesAppId(
              buildPlanFlow(prevCard.todos, {
                title: prevCard.title ?? "Plan",
                ...(prevCard.desc ? { desc: prevCard.desc } : {}),
                ...(prevCard.document ? { document: prevCard.document } : {}),
                phase: "proposed",
                superseded: true,
                data: {
                  actionType: "plan-approval",
                  agentSlug: ctx.agentSlug,
                  conversationId: ctx.conversationId,
                  channelId: ctx.channelId,
                  userId: ctx.senderId,
                },
              }),
              ctx.spacesAppId,
            );
            await spacesAppFetch(
              "/chat/updateMessage",
              { messageId: prevCard.messageId, flowJSON: supersededFlow, userId: ctx.spacesAppUserId, channelId: ctx.channelId },
              token,
            );
          } catch (e) {
            log.warn("Failed to supersede prior plan card (non-fatal)", {
              error: errMsg(e),
            });
          }
        }
        // Terminal in the durable store too, whether or not the card repaint
        // above succeeded: a superseded plan must fail the approve guard forever,
        // not just until its Redis pointer is overwritten.
        if (prevBinding) {
          await markPlanBindingStatus(prevBinding.id, "superseded").catch((e) => {
            log.warn("Failed to mark prior plan binding superseded (non-fatal)", {
              error: errMsg(e),
            });
          });
        }
      }

      const flow = withSpacesAppId(
        buildPlanFlow(planTodos, {
          title: pendingPlan.title,
          ...(pendingPlan.desc ? { desc: pendingPlan.desc } : {}),
          ...(pendingPlan.document ? { document: pendingPlan.document } : {}),
          phase,
          // Bug 1: trivial plans skipped the approval gate — flag it so the card
          // shows an "Auto-approved" chip instead of a plain "Approved" one, plus
          // the decision time for the audit footer.
          ...(trivial ? { autoApproved: true, approvedAt: planApprovedAt } : {}),
          ...(phase === "proposed"
            ? {
                data: {
                  actionType: "plan-approval",
                  agentSlug: ctx.agentSlug,
                  conversationId: ctx.conversationId,
                  channelId: ctx.channelId,
                  userId: ctx.senderId,
                },
              }
            : {}),
        }),
        ctx.spacesAppId,
      );

      const planResp = (await spacesAppFetch(
        "/chat/postMessage",
        {
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          flow,
          userId: ctx.spacesAppUserId,
        },
        token,
      )) as { messageId?: string; id?: string; data?: { messageId?: string; id?: string } };
      const planMessageId = planResp?.messageId ?? planResp?.id ?? planResp?.data?.messageId ?? planResp?.data?.id;
      if (planMessageId) {
        // Persist so Turn 2's todo-write updates THIS same card in place, and so
        // flow-action.ts's plan-approval can carry it forward.
        await setSession(sessionId, { ...ctx, planMessageId }).catch(() => {});
      } else {
        // No messageId in the postMessage response → Turn 2's todo-write can't
        // update this card in place and will post a NEW one (duplicate). Surface
        // it so a Spaces API contract change is caught instead of failing silently.
        log.warn(`Plan card posted but no messageId returned — Turn 2 may post a duplicate card (conv=${ctx.conversationId})`, { planResp });
      }
      log.info(`Posted plan card (${phase}) in thread ${ctx.conversationId}`);

      // Bug 8: track the active proposed card so the NEXT re-plan can supersede
      // it; a trivial/auto-run plan leaves nothing to approve, so clear instead.
      if (ctx.conversationId && ctx.agentSlug) {
        if (!trivial && planMessageId) {
          await setActivePlanCard(ctx.conversationId, ctx.agentSlug, {
            messageId: planMessageId,
            todos: planTodos,
            ...(pendingPlan.title ? { title: pendingPlan.title } : {}),
            ...(pendingPlan.desc ? { desc: pendingPlan.desc } : {}),
            ...(pendingPlan.document ? { document: pendingPlan.document } : {}),
          }).catch(() => {});
          // Durable mirror of the line above. The Redis pointer and the session
          // both expire in 24h, but the card in the thread does not — this row is
          // what lets someone approve a plan days later. It carries everything
          // flow-action.ts needs with NO surviving Redis state: the executable
          // todos, the card's routing, and the proposer (the only user allowed to
          // act on it). Best-effort: a failure here costs durability, never the
          // card, and the Redis fast path still covers the first 24h.
          if (ctx.agentOrgId && ctx.spacesAppId && ctx.spacesAppUserId) {
            await upsertPlanBinding({
              orgId: ctx.agentOrgId,
              conversationId: ctx.conversationId,
              channelId: ctx.channelId,
              messageId: planMessageId,
              spacesAppId: ctx.spacesAppId,
              spacesAppUserId: ctx.spacesAppUserId,
              agentSlug: ctx.agentSlug,
              data: {
                todos: planTodos,
                ownerUserId: ctx.senderId,
                ...(pendingPlan.title ? { title: pendingPlan.title } : {}),
                ...(pendingPlan.desc ? { desc: pendingPlan.desc } : {}),
                ...(pendingPlan.document ? { document: pendingPlan.document } : {}),
              },
            }).catch((e) => {
              log.warn("Failed to persist plan binding — approval will expire with Redis (non-fatal)", {
                error: errMsg(e),
              });
            });
          } else {
            log.warn(
              `Plan card posted without org/app context — no durable binding written, approval expires in 24h (conv=${ctx.conversationId})`,
            );
          }
          // Fresh proposal awaiting approval: reset any prior run's exec meta so
          // stale approvedTitles/autoApproved can't leak into this plan. The
          // approve flow-action writes the real meta before it dispatches Turn 2.
          await clearPlanExecMeta(ctx.conversationId, ctx.agentSlug).catch(() => {});
        } else {
          await clearActivePlanCard(ctx.conversationId, ctx.agentSlug).catch(() => {});
        }
      }

      // Trivial plan: skip the user gate — auto-dispatch Turn 2 (auto mode)
      // immediately. Mirrors the flow-action.ts plan-approval dispatch shape.
      if (trivial) {
        // Conversation-mode run owner == sender (see runOwnerId derivation).
        const planRunOwnerId = ctx.senderId;
        const task =
          "Execute this approved plan:\n" +
          planTodos.map((t, i) => `${i + 1}. ${t.title}`).join("\n");
        const fastModeEnabled = await resolveFastMode(
          ctx.conversationId,
          ctx.agentSlug ?? "",
          undefined,
        ).catch(() => false);
        const dispatchPayload: Record<string, unknown> = {
          userId: planRunOwnerId,
          task,
          conversationId: ctx.conversationId,
          channelId: ctx.channelId,
          agentSlug: ctx.agentSlug,
          orgId: ctx.agentOrgId,
          callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
          // Required for Turn 2's todo-write progress to reach /webhook/progress
          // and advance the plan card live — without it postProgress no-ops (see
          // the flow-action.ts plan-approval dispatch for the full rationale).
          progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
          mode: "auto",
          planContinuation: true,
          fastMode: fastModeEnabled,
        };
        // Deterministic plan facts for Turn 2's live render, written BEFORE
        // dispatch so the very first todo-write sees them: trivial ⇒ auto-approved
        // chip; approvedTitles = every todo (nothing was rejected in a trivial run).
        if (ctx.conversationId && ctx.agentSlug) {
          await setPlanExecMeta(ctx.conversationId, ctx.agentSlug, {
            autoApproved: true,
            approvedTitles: planTodos.map((t) => normalizePlanTitle(t.title)),
            approvedAt: planApprovedAt,
            ...(pendingPlan.title ? { title: pendingPlan.title } : {}),
            ...(pendingPlan.desc ? { desc: pendingPlan.desc } : {}),
            ...(pendingPlan.document ? { document: pendingPlan.document } : {}),
          }).catch(() => {});
        }
        const run = await runFor(dispatchPayload, { userId: planRunOwnerId });
        if (run.ok) {
          // Register Turn 2's session so its /result resolves agent context and
          // its todo-write updates the SAME plan card (carry planMessageId). The
          // "Auto-approved" chip is driven by the durable plan-exec meta set
          // above (deterministic, race-free), not a session flag.
          await setSession(run.sessionId, {
            ...ctx,
            task,
            mode: "auto",
            pendingPlan: { todos: planTodos },
            ...(planMessageId ? { planMessageId } : {}),
          }).catch(() => {});
          // Light the "working" pill immediately — Turn 2 was dispatched DIRECT through
          // runFor (bypassing the normal mention path that posts this), so
          // without it the indicator only appears on the first tool-call tick.
          void emitAgentWorkingSignal({
            sessionId: run.sessionId,
            conversationId: ctx.conversationId,
            channelId: ctx.channelId,
            agentSlug: ctx.agentSlug,
            agentName: ctx.agentName,
            spacesAppUserId: ctx.spacesAppUserId,
            bot: ctx.bot,
            toolLabel: "Starting the plan…",
          });
          log.info(`Auto-dispatched trivial plan Turn 2 session=${run.sessionId} conv=${ctx.conversationId}`);
        } else {
          log.warn(`Trivial plan Turn 2 dispatch failed conv=${ctx.conversationId}`, { run });
        }
      }
    } catch (err) {
      log.warn("Failed to post/dispatch plan card (non-fatal)", {
        error: errMsg(err),
      });
    }
    return;
  }

  // ── Agent authoring: propose-agent drafted an agent ────────────────────────
  // Handled HERE — before the empty-result notice below (propose-agent ships
  // result: "" because the CARD is the deliverable) and before the normal
  // text-posting path. Conversation mode only: a draft needs a human to approve
  // it, and the twin flow has its own approval surface.
  //
  // Nothing is created here. The draft is persisted as an AgentRequest row and
  // the card carries only its requestId, so the spec the user approves is the
  // spec that gets created — it never round-trips through the browser.
  const pendingAgentCard = payload.pendingAgentCard;
  const agentCardDeliverable =
    ctx.responseMode === "conversation" && !!ctx.agentSlug && !!ctx.agentOrgId;
  if (pendingAgentCard && !agentCardDeliverable) {
    // The card can't be posted without a thread and an org. Falling through
    // lands on the empty-result notice ("Sorry…"), which is honest but says
    // nothing about why — log the real reason so this is one grep away instead
    // of a mystery.
    log.warn(
      `[agent-card] dropping ${pendingAgentCard.variant} card — responseMode=${ctx.responseMode} agentSlug=${ctx.agentSlug ?? "(none)"} orgId=${ctx.agentOrgId ?? "(none)"}`,
    );
  }

  // ── Capability card: the agent describing itself ───────────────────────────
  // Emitted by describe-agent ("what can you do?"). Unlike the draft, this does
  // NOT short-circuit: the card accompanies the reply, so we post it and let the
  // normal text path run. `postedAgentProfileCard` then stops the empty-result
  // notice from firing when the card WAS the whole answer.
  //
  // Authority: the identity is read from the target agent's own row. The pod
  // only names a slug — nothing the model wrote reaches this card, so an agent
  // cannot advertise a capability it was never granted.
  let postedAgentProfileCard = false;
  const agentCardIdentity = ctx.agentOrgId && ctx.agentSlug
    ? {
        agentSlug: ctx.agentSlug,
        orgId: ctx.agentOrgId,
        userId: ctx.senderId,
        conversationId: ctx.conversationId,
        channelId: ctx.channelId,
        spacesAppId: ctx.spacesAppId ?? undefined,
      }
    : null;
  const connectorCardIdentity = {
    agentSlug: ctx.agentSlug,
    agentOrgId: ctx.agentOrgId ?? null,
    userId: ctx.senderId,
    conversationId: ctx.conversationId,
    channelId: ctx.channelId,
    spacesAppId: ctx.spacesAppId ?? undefined,
  };
  const agentCardTarget = {
    kind: "spaces" as const,
    channelId: ctx.channelId,
    conversationId: ctx.conversationId,
    spacesAppUserId: ctx.spacesAppUserId,
    bot: ctx.bot,
  };
  if (pendingAgentCard?.variant === "profile" && agentCardDeliverable && agentCardIdentity) {
    try {
      const targetSlug = pendingAgentCard.slug?.trim() || ctx.agentSlug!;
      postedAgentProfileCard = Boolean(await renderAgentProfileCard(targetSlug, agentCardIdentity, agentCardTarget));
    } catch (err) {
      // Non-fatal: the reply itself still posts below.
      log.warn("Failed to post agent profile card (non-fatal)", { error: errMsg(err) });
    }
  }
  const connectorSuggestions = payload.pendingConnectorSuggestions;
  if (connectorSuggestions && agentCardDeliverable) {
    try {
      await renderConnectorSuggestCard({
        suggestions: connectorSuggestions,
        blockedConnectors: payload.blockedConnectors,
        id: connectorCardIdentity,
        target: agentCardTarget,
      });
    } catch (err) {
      log.warn("Failed to post connector suggestions (non-fatal)", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // AI provider suggestions, from the agent's suggest-providers call only. The
  // server used to infer these from the user's message; that fired the whole
  // roster at "what model are you using?" and offered a provider the user was
  // already connected to, so the inference was removed.
  const providerSuggestions = payload.pendingProviderSuggestions;
  if (providerSuggestions && agentCardDeliverable) {
    try {
      await renderProviderSuggestCard({
        suggestions: providerSuggestions,
        id: connectorCardIdentity,
        target: agentCardTarget,
      });
    } catch (err) {
      log.warn("Failed to post provider suggestions (non-fatal)", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (pendingAgentCard?.variant === "summary" && agentCardDeliverable && agentCardIdentity) {
    try {
      postedAgentProfileCard = Boolean(await renderAgentSummaryCard(agentCardIdentity, agentCardTarget));
    } catch (err) {
      log.warn("Failed to post agent roster summary (non-fatal)", { error: errMsg(err) });
    }
  }

  if (pendingAgentCard?.variant === "profile-list" && agentCardDeliverable && agentCardIdentity) {
    try {
      postedAgentProfileCard = Boolean(
        await renderAgentProfileListCard(pendingAgentCard.slugs, agentCardIdentity, agentCardTarget),
      );
    } catch (err) {
      log.warn("Failed to post agent list card (non-fatal)", { error: errMsg(err) });
    }
  }

  if (
    pendingAgentCard?.variant === "draft" &&
    ctx.responseMode === "conversation" &&
    ctx.agentSlug &&
    ctx.agentOrgId
  ) {
    await postAgentDraftCard({
      spec: pendingAgentCard.agent,
      ctx: {
        agentSlug: ctx.agentSlug,
        agentOrgId: ctx.agentOrgId,
        requesterId: ctx.senderId,
        channelId: ctx.channelId,
        conversationId: ctx.conversationId,
        spacesAppUserId: ctx.spacesAppUserId,
        spacesAppId: ctx.spacesAppId,
        bot: ctx.bot,
      },
      runOwnerId,
      ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
      log,
    });
    await deleteSession(sessionId).catch(() => {});
    return;
  }

  // CHECKER RUNS ARE SILENT. Their verdicts are already persisted to the ledger
  // via /internal/experiments/:id/reviews and surface in `/experiment findings`.
  // Posting them to the thread adds noise AND interleaves with real
  // conversation: a checker that finishes after the user's next message reads
  // as a reply to it.
  if (ctx.suppressThreadReply) {
    log.info(`[webhook/result] suppressed thread reply for silent run session=${sessionId} agent=${ctx.agentSlug ?? ""}`);
    await deleteSession(sessionId);
    return;
  }

  const draftCardIsTheReply = draftCardCarriesReply({
    completed: payload.status === "completed",
    conversation: ctx.responseMode === "conversation",
    actions: pendingActionList.map((a) => ({
      rendersDraftCard: rendersAgentDraftCard(a, ctx),
      rejected: Boolean(pendingActionValidation.get(a)?.error),
    })),
    hasAttachments: Boolean(payload.attachments?.length),
    hasPendingResponses: Boolean(payload.pendingResponses?.length),
    replyText: typeof payload.result === "string" ? payload.result : "",
  });

  // Notify user if result is empty (but not if copilot has pendingResponses, and
  // not when a capability card was just posted — there the card IS the answer
  // and an apology under it would be nonsense).
  // ATTACHMENTS COUNT AS AN ANSWER. Without `!payload.attachments?.length` here,
  // a run whose entire output is a file — a rendered video, a PDF, a report zip —
  // falls into the empty-result branch: the user is told "I didn't have a final
  // answer to show" and the file is DROPPED, never posted. Observed live: a
  // 92 KB explainer.mp4 rendered successfully, the run completed, and the thread
  // got the apology instead of the video.
  if (
    !resultWithCitations.trim() &&
    !payload.attachments?.length &&
    !payload.pendingResponses?.length &&
    !postedAgentProfileCard &&
    !draftCardIsTheReply &&
    !postedQuestion
  ) {
    if (deferCompletedRecoveryForEmptyResult) {
      const recoveryEmptyResult = await handleRunCompletion(sessionId, "failed", "empty_result").catch((err) => {
        log.warn(`[webhook/result] Failed to process empty result for ${sessionId} in run recovery`, {
          error: errMsg(err),
        });
        return null;
      });
      externalCallbackSessionId = recoveryEmptyResult?.rootSessionId ?? sessionId;
      if (recoveryEmptyResult?.stale || recoveryEmptyResult?.retried) {
        log.info(
          `[webhook/result] Empty result suppressed while recovery continues session=${sessionId} root=${externalCallbackSessionId}`
        );
        return;
      }
      if (recoveryEmptyResult?.exhausted || recoveryEmptyResult?.terminalDrop) {
        // Recovery owns the one terminal notice. Do not add the generic empty
        // result apology underneath the exhaustion/non-retryable failure card.
        log.info(
          `[webhook/result] Empty result notice suppressed after terminal recovery outcome session=${sessionId} root=${externalCallbackSessionId}`
        );
        return;
      }
    }

    // Capacity failures often surface as an EMPTY result (status=completed,
    // emptyReason=provider_capacity), not status=failed — so hook the auto-retry
    // here too. The card replaces the generic "try again in a moment" notice.
    if (payload.emptyReason === "provider_capacity") {
      const scheduled = await scheduleCapacityRetryIfNeeded(ctx, payload, true).catch(() => false);
      if (scheduled) {
        await deleteSession(sessionId).catch(() => {});
        return;
      }
    }

    log.warn("Empty result — notifying user", {
      ...(payload.emptyReason ? { emptyReason: payload.emptyReason } : {}),
      ...(payload.emptyReasonDetail ? { emptyReasonDetail: payload.emptyReasonDetail } : {}),
    });
    try {
      const token = ctx.bot;
      // Raw payload.error must not be surfaced to users (leak risk). But when
      // claw tagged the blank as a provider failure after a fallback (429 /
      // quota / transient error / empty completion), say so — and include the
      // safe, sanitized underlying detail it forwarded — so the user knows it's
      // a transient provider issue to retry, not the agent having nothing to say.
      const usedTools = (payload.toolsUsed?.length ?? 0) > 0;
      const sorryText = payload.emptyReason === "provider_capacity"
        ? `The AI provider had a temporary problem and couldn't complete your request${payload.emptyReasonDetail ? ` — \`${payload.emptyReasonDetail}\`` : ""}. Please try again in a moment.`
        : usedTools
          ? "Sorry — I completed some steps but didn't have a final answer to show. Please try rephrasing, or send your message again."
          : "Sorry, I wasn't able to produce a response. Please try sending your message again.";
      await postAgentMessage(
        { spacesAppUserId: ctx.spacesAppUserId, bot: token },
        {
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          markdownText: sorryText,
          metadata: { contentFormat: "markdown" },
        }
      );
    } catch (err) {
      log.error("Failed to send empty-result notice", { error: errMsg(err) });
    }
    return;
  }

  // Don't delete session yet — agent conversations may continue
  // sessionStore.delete(sessionId);

  try {
    const token = ctx.bot;

    // pendingResponses (Verify Responses OR copilot) are posted RAW below,
    // unlike the normal result path which runs prepareAgentResultForPosting.
    // That meant an agent's plain `@Name` never became a clickable/notifying
    // mention on verify-responses/copilot replies. Resolve them here too:
    // prefer the triggering human's Spaces session (best user-search scope),
    // fall back to the agent's bot token. Fail-open — return the text unchanged
    // on any error so the reply still posts.
    const pendingSenderAuth = payload.pendingResponses?.length
      ? await resolveAgentSpacesAuth({
          clawAgentId: ctx.agentId ?? (await clawAgentIdForSlug(ctx.agentSlug, ctx.agentOrgId)),
          userId: ctx.senderSpacesUserId ?? ctx.senderId,
          workspaceId: ctx.workspaceId ?? null,
          caller: "webhook",
        })
      : null;
    const resolvePendingMentions = async (text: string): Promise<string> => {
      const clawAgentId = ctx.bot?.clawAgentId ?? ctx.agentId;
      if (!text.trim() || !clawAgentId) return text;
      try {
        // Looked up as the agent in the run's workspace, else the agent's own.
        const wsId = pendingSenderAuth?.workspaceId ?? ctx.workspaceId
          ?? (ctx.spacesAppUserId ? await getSpacesUserWorkspaceId(ctx.spacesAppUserId) : null);
        const resolved = wsId
          ? await resolveUnboundMentions(text, buildSpacesMentionLookups({ clawAgentId, workspaceId: wsId }))
          : text;
        return expandSpacesMentions(resolved);
      } catch (err) {
        log.warn(`pending-response mention resolution failed — posting raw: ${errMsg(err)}`);
        return text;
      }
    };

    // The result-webhook `payload.toolInvocations` carries ONLY the parent
    // agent's own tool calls. Nested subagent CHILD invocations — each with its
    // own citations, and the rows the inline `[clf-<toolCallId>#n]` tokens
    // actually reference — are live-streamed into the AgentRun during the run
    // (appendToolInvocation) and unioned at finalize. Read the persisted run
    // back and merge (dedupe by toolCallId, streamed children first) so citation
    // baking sees the full flat list the /messages sidebar path also uses.
    // Without this, subagent citations (Google/Spaces subagents) never resolve.
    const mergeInvocationsById = (...lists: unknown[]): unknown[] => {
      const out: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      const keyFor = (inv: Record<string, unknown>): string =>
        String(inv["toolCallId"] ?? `${inv["toolName"] ?? ""}-${inv["startedAt"] ?? ""}`);
      for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const inv of list) {
          if (!inv || typeof inv !== "object") continue;
          const k = keyFor(inv as Record<string, unknown>);
          if (seen.has(k)) continue;
          seen.add(k);
          out.push(inv as Record<string, unknown>);
        }
      }
      return out;
    };
    // Citations are SESSION-scoped, not turn-scoped: a follow-up turn often
    // re-cites a `[clf-<toolCallId>#n]` chunk produced by a tool call in an
    // EARLIER turn (the tool isn't re-run, so that toolCallId is absent from
    // this run's invocations). Union tool invocations across (a) this run's
    // persisted/enriched row, (b) EVERY prior run in the same conversation, and
    // (c) the raw payload — dedupe by toolCallId, this run first. Token-scoping
    // in buildThreadCitationMeta then bakes only the invocations a token
    // actually references, so the union is just the resolution pool.
    let citationInvocations: unknown = payload.toolInvocations;
    try {
      const lists: unknown[] = [];
      if (sessionId) {
        const persistedRun = await agentRunRepository.findBySessionId(sessionId);
        if (Array.isArray(persistedRun?.toolInvocations)) {
          lists.push(persistedRun.toolInvocations);
        }
      }
      if (ctx.conversationId && ctx.senderId) {
        // A teammate's earlier turn in this thread is citable too (not one that used their own credential).
        const p = currentPrincipal();
        if (p && ctx.agentSlug) await sharedRuns(p, ctx.conversationId, ctx.agentSlug);
        const priorRuns = await agentRunRepository.listByConversation(
          ctx.conversationId,
          ctx.senderId,
          { limit: 50 },
        );
        for (const r of priorRuns) {
          if (Array.isArray(r.toolInvocations)) lists.push(r.toolInvocations);
        }
      }
      lists.push(payload.toolInvocations);
      const merged = mergeInvocationsById(...lists);
      if (merged.length > 0) citationInvocations = merged;
    } catch (e) {
      log.warn(`Failed to assemble citation invocations for baking: ${errMsg(e)}`);
    }

    // Build the /chat/postMessage `metadata` for a bot reply, baking in the
    // citation lookup scoped to the tokens in THIS message's text (see
    // buildThreadCitationMeta). Used by the copilot/pendingResponses posts
    // below, which deliver the answer via a different path than the normal
    // conversation branch (convMetadata) and would otherwise ship no citations.
    const runOriginMeta: Record<string, unknown> = payload.localHarness
      ? { clawRunOrigin: { kind: "local-harness", ...payload.localHarness } }
      : {};

    const cleanForThread = (text: string): string => {
      const tc = buildThreadCitationMeta(citationInvocations, text);
      return cleanSpacesAnswer(text, {
        renderableToolCallIds: new Set(tc?.clawCitations.map((c) => c.toolCallId) ?? []),
      });
    };

    const buildPostMetadata = (text: string): Record<string, unknown> => {
      const meta: Record<string, unknown> = { contentFormat: "markdown", ...runOriginMeta };
      const tc = buildThreadCitationMeta(citationInvocations, text);
      if (tc) {
        meta["clawCitations"] = tc.clawCitations;
        meta["clawCitationIcons"] = tc.clawCitationIcons;
      }
      return meta;
    };

    const dispatchAgentChain = async (): Promise<void> => {
      // ── Agent chaining: channel-level workflow keyed by (channelId, rootAgentSlug) ──
      // Experiment/understanding epochs are exempt: they fire dozens of times per
      // run and their result is a proof artifact, not a user turn to hand off. A
      // chain here just makes the next agent (e.g. euler-reviewer) reject every
      // epoch, once per epoch. The user drives the loop; the loop does not chain.
      if (ctx.isExperiment) {
        log.info(`Chain: skipped for experiment epoch (conversation=${ctx.conversationId})`);
      } else if (ctx.agentSlug && ctx.agentOrgId) {
        try {
          const rootAgentSlug = ctx.rootAgentSlug ?? ctx.agentSlug;
          const binding = await agentChainWorkflowRepository.findActiveWorkflowForChannel(ctx.channelId, rootAgentSlug, ctx.senderId);
          if (!binding) {
            log.info(`Chain: no active workflow bound for channel=${ctx.channelId} root=${rootAgentSlug}`);
            return;
          }

          const workflow = parseWorkflowDefinition(binding.workflow.definition);
          if (!workflow) {
            log.warn(`Chain: workflow ${binding.workflowId} has invalid definition`);
            return;
          }

          const currentDepth = ctx.chainDepth ?? 0;
          const isCycleWorkflow = hasWorkflowCycle(workflow);
          const maxDepth = isCycleWorkflow
            ? 3
            : Math.max(1, Math.min(workflow.maxDepth ?? 6, 12));
          if (currentDepth >= maxDepth) {
            await spacesAppFetch("/chat/postMessage", {
              channelId: ctx.channelId,
              conversationId: ctx.conversationId,
              text: isCycleWorkflow
                ? `<span data-mention="" data-mention-type="user" data-user-id="${ctx.senderId}" data-username="${ctx.senderName}" class="chat-input-mention">@${ctx.senderName}</span> Agent workflow cycle limit is breached (3 turns).`
                : `<span data-mention="" data-mention-type="user" data-user-id="${ctx.senderId}" data-username="${ctx.senderName}" class="chat-input-mention">@${ctx.senderName}</span> Agent workflow reached max depth (${maxDepth}).`,
              userId: ctx.spacesAppUserId,
            }, token).catch(() => {});
            log.info(`Chain: max depth ${maxDepth} reached for workflow ${binding.workflowId} (cycle=${isCycleWorkflow})`);
            return;
          }

          const toolsUsed = (payload as { toolsUsed?: string[] }).toolsUsed ?? [];
          const resultText = resolveChainResultText(payload.result, payload.pendingResponses);
          // Feed the judge the REAL original user request, not the interpolated
          // hand-off prompt (which `ctx.task` becomes after hop 1). On the first
          // hop ctx.rootTask is unset and ctx.task IS the original request.
          const originalTask = ctx.rootTask ?? ctx.task;
          const selected = await selectNextWorkflowEdge(workflow, ctx.agentSlug, toolsUsed, resultText, originalTask, payload.toolInvocations, {
            userId: ctx.senderId, agentSlug: ctx.agentSlug, conversationId: ctx.conversationId, orgId: ctx.agentOrgId,
          });

          if (!selected) {
            log.info(`Chain: no matching edge from ${ctx.agentSlug} in workflow ${binding.workflowId}`);
            return;
          }

          const taskTemplate = selected.edge.taskTemplate ?? selected.nextNode.taskTemplate ?? "{{result}}";
          const interpolatedTask = interpolateChainTask(taskTemplate, {
            result: resultText.slice(0, 4000),
            agentSlug: ctx.agentSlug,
            channelId: ctx.channelId,
            conversationId: ctx.conversationId,
            rootAgentSlug,
          });

          const targetAgentSlug = selected.nextNode.agentSlug;
          const targetAgentRow = await agentRepository.findBySlug(targetAgentSlug, ctx.agentOrgId);
          const targetBot: BotRef | undefined = targetAgentRow ? { clawAgentId: targetAgentRow.id, workspaceId: ctx.workspaceId ?? null } : undefined;
          const targetBotUserId = targetBot ? await botUserIdFor(targetBot) : "";
          if (!targetAgentRow || !targetBot || !targetBotUserId) {
            log.error(`Chain: target agent "${targetAgentSlug}" not found or not added to this Spaces workspace`);
            return;
          }

          // Hand the next agent the previous agent's FINAL output verbatim (via
          // `context`, independent of whether the task template used {{result}}),
          // plus any attachments the previous agent produced — so artifacts (CSV,
          // PDF, screenshots, …) carry across the hop instead of being dropped.
          // The human's original request and the files on it are pinned on every
          // hop too: they reach only the first agent through the @mention path,
          // and a later agent otherwise never sees them.
          const rootAttachmentRefs = ctx.rootAttachments ?? [];
          const rootFiles = rootAttachmentRefs.length > 0
            ? await downloadRootAttachments(rootAttachmentRefs, {
                appToken: await botBearer(targetBot).catch(() => ""),
                scopeId: ctx.conversationId || ctx.channelId || "unscoped",
              })
            : { attachments: [], failed: [] };
          if (rootFiles.failed.length > 0) {
            log.warn(`Chain: could not carry original file(s) to ${targetAgentSlug}: ${rootFiles.failed.join(", ")}`);
          }
          const handoffContext = buildHandoffContext({
            rootTask: originalTask,
            senderName: ctx.senderName,
            rootFileNames: rootFiles.attachments.map((att) => att.fileName),
            failedFileNames: rootFiles.failed,
            previousAgentSlug: ctx.agentSlug ?? "",
            previousOutput: resultText,
          });
          const forwardedAttachments = mergeHandoffAttachments(rootFiles.attachments, payload.attachments ?? []);

          const run = await runFor({
            userId: ctx.senderId,
            task: interpolatedTask,
            context: handoffContext,
            ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
            agentSlug: targetAgentSlug,
            orgId: targetAgentRow.orgId,
            eventType: "APP_MENTIONED",
            channelId: ctx.channelId,
            ...(forwardedAttachments.length > 0 ? { attachments: forwardedAttachments } : {}),
            callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
            progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
          }, { userId: ctx.senderId });

          if (!run.ok) { log.error(`Chain trigger HTTP ${run.status}: ${run.error}`); return; }

          if (run.sessionId) {
            const targetContext: SessionContext = {
              mentionedUserId: targetBotUserId,
              senderId: ctx.senderId,
              senderName: ctx.senderName,
              channelId: ctx.channelId,
              channelName: ctx.channelName,
              conversationId: ctx.conversationId,
              task: interpolatedTask,
              rootTask: originalTask,
              ...(rootAttachmentRefs.length > 0 ? { rootAttachments: rootAttachmentRefs } : {}),
              agentId: targetAgentRow.id,
              agentOrgId: targetAgentRow.orgId ?? null,
              agentSlug: targetAgentSlug,
              responseMode: "conversation",
              bot: targetBot,
              spacesAppId: targetAgentRow.spacesAppId ?? "",
              spacesAppUserId: targetBotUserId,
              ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
              chainDepth: currentDepth + 1,
              rootAgentSlug,
              workflowId: binding.workflowId,
              triggerSource: "spaces",
              ...(ctx.traceId ? { traceId: ctx.traceId } : {}),
            };
            await setSession(run.sessionId, targetContext);
            const targetDispatchPayload = {
              userId: ctx.senderId,
              task: interpolatedTask,
              context: handoffContext,
              conversationId: ctx.conversationId,
              agentSlug: targetAgentSlug,
              orgId: targetAgentRow.orgId,
              eventType: "APP_MENTIONED",
              traceId: ctx.traceId ?? run.sessionId,
              ...(forwardedAttachments.length > 0 ? { attachments: forwardedAttachments } : {}),
              callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
              progressUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/progress`,
              channelId: ctx.channelId,
            };
            await registerRunRecovery({
              rootSessionId: run.sessionId,
              maxRetries: CONFIG.runRecoveryMaxRetries,
              timeoutMs: CONFIG.runRecoveryTimeoutMs,
              retryBackoffMs: CONFIG.runRecoveryBackoffMs,
              dispatchPayload: targetDispatchPayload,
              sessionContext: targetContext,
            });

            log.info(`Chain: ${ctx.agentSlug} → ${targetAgentSlug} (step ${currentDepth + 1}/${maxDepth}, workflow ${binding.workflowId})`);
            await postAgentMessage(
              { spacesAppUserId: ctx.spacesAppUserId, bot: token },
              {
                channelId: ctx.channelId,
                conversationId: ctx.conversationId,
                markdownText: `⛓️ **Agent workflow**: \`${ctx.agentSlug}\` → \`${targetAgentSlug}\` (step ${currentDepth + 1}/${maxDepth})`,
                metadata: { contentFormat: "markdown" },
              }
            ).catch(() => {});
          }
        } catch (chainErr) {
          log.error("Chain trigger failed (non-fatal):", { error: errMsg(chainErr) });
        }
      }
    };

    // ── Copilot mode: post pendingResponses instead of result.text ──
    if (payload.pendingResponses?.length) {
      if (ctx.responseMode === "approval") {
        // Merge copilot responses into a single result for the approval DM
        const combinedResult = payload.pendingResponses.map((pr) => pr.message).join("\n\n");
        const dmResult = (await spacesAppFetch("/channel/openDm", {
          targetUserId: ctx.mentionedSpacesUserId ?? ctx.mentionedUserId,
          workspaceId: ctx.workspaceId ?? "",
        }, token)) as { channelId: string };

        const twinFlow = sealCard(withSpacesAppId(buildTwinApprovalFlow({
          delivery: { action: "reply", message: combinedResult },
          ...(ctx.sourceMessageId ? { sourceMessageId: ctx.sourceMessageId } : {}),
          targetChannelId: ctx.channelId,
          targetConversationId: ctx.conversationId,
          mentionedUserId: ctx.mentionedSpacesUserId ?? ctx.mentionedUserId,
          workspaceId: ctx.workspaceId ?? "",
          senderId: ctx.senderSpacesUserId ?? ctx.senderId,
          senderName: ctx.senderName,
          channelName: ctx.channelName,
          task: ctx.task,
          ...(ctx.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
          dmChannelId: dmResult.channelId,
          spacesBaseUrl: CONFIG.spacesAppUrl,
        }), ctx.spacesAppId));

        await spacesAppFetch("/chat/postMessage", {
          channelId: dmResult.channelId,
          flow: twinFlow,
          userId: ctx.spacesAppUserId,
        }, token);

        log.info(`Digital Twin (copilot): sent approve/decline DM to ${ctx.mentionedUserId}`);
        await deleteSession(sessionId);
        return;
      }


      if (payload.attachments?.length) {
        // Run the combined reply + attachments through prepareAgentResultForPosting
        // BEFORE uploading. Previously this branch appended every raw attachment
        // into one /files/filesUpload, which is fronted by multer's `files: 10`
        // cap — an agent that produced >10 artifacts (e.g. 11 screenshots) tripped
        // `400 "Unexpected field"` (LIMIT_UNEXPECTED_FILE), and with no fallback
        // here the whole reply was dropped (run completes, thread shows nothing).
        // prepare() bundles >MAX_ATTACHMENTS_PER_MESSAGE into gallery+zip so we
        // never exceed the cap, and length-guards the body. Mentions are already
        // resolved via resolvePendingMentions, so we don't pass a sender token.
        const combinedText = cleanForThread(await resolvePendingMentions(
          payload.pendingResponses.map((pr) => pr.message).join("\n\n"),
        ));
        const prepared = await prepareAgentResultForPosting(
          combinedText,
          payload.attachments as OutgoingAttachment[],
          { ...(ctx.agentSlug ? { agentSlug: ctx.agentSlug } : {}) },
        );
        const form = new FormData();
        for (const att of prepared.attachments) {
          const buffer = Buffer.from(att.data, "base64");
          const blob = new Blob([buffer], { type: att.mimeType });
          form.append("files", blob, att.fileName);
        }
        form.append("channelId", ctx.channelId);
        form.append("conversationId", ctx.conversationId);
        form.append("userId", ctx.spacesAppUserId);
        form.append("markdownText", prepared.text);
        form.append("metadata", JSON.stringify(buildPostMetadata(prepared.text)));
        try {
          await spacesAppFetchMultipart("/files/filesUpload", form, token);
          log.info(`Copilot: uploaded ${prepared.attachments.length} attachment(s) with response(s) in thread ${ctx.conversationId}`);
        } catch (err) {
          // Attachment upload failed — don't drop the whole reply. Post the text
          // answer via /chat/postMessage so the user still gets the response;
          // only the files couldn't be delivered. Mirrors the normal result path.
          log.warn(
            `Copilot: attachment upload failed for ${ctx.agentSlug} — falling back to text-only reply`,
            { error: errMsg(err) },
          );
          const fileNote = `_Couldn't attach ${prepared.attachments.length} file(s) (upload failed)._`;
          const fallbackText = prepared.text?.trim()
            ? `${prepared.text}\n\n${fileNote}`
            : `${fileNote} Please try again.`;
          await postAgentMessage(
            { spacesAppUserId: ctx.spacesAppUserId, bot: token },
            {
              channelId: ctx.channelId,
              conversationId: ctx.conversationId,
              markdownText: fallbackText,
              metadata: buildPostMetadata(fallbackText),
            }
          );
          log.info(`Copilot: posted text-only fallback after attachment upload failure in thread ${ctx.conversationId}`);
        }
      } else {
        for (const pr of payload.pendingResponses) {
          const prText = cleanForThread(await resolvePendingMentions(pr.message));
          await postAgentMessage(
            { spacesAppUserId: ctx.spacesAppUserId, bot: token },
            {
              channelId: ctx.channelId,
              conversationId: ctx.conversationId,
              markdownText: prText,
              metadata: buildPostMetadata(prText),
            }
          );
        }
        log.info(`Copilot: posted ${payload.pendingResponses.length} response(s) in thread ${ctx.conversationId}`);
      }

      // Persist the reply as a ChatMessage so the Claw chat window (which reads
      // ONLY chat_messages) can show it. Both Verify-Responses and copilot modes
      // deliver the turn via pendingResponses with an EMPTY result.text (see the
      // "Verify Responses OR copilot" note above), so the normal save in the
      // resultWithCitations branch is skipped — without this, EVERY reply from
      // such agents (e.g. xyne-spaces-architect) is invisible in the chat window
      // and its tool calls can't pair to an assistant row. Uses ctx.agentSlug +
      // runOwnerId to match the user-message rows (also written under the run
      // owner) so the per-agent scope and per-user ACL on read both line up.
      // `!resultWithCitations.trim()` guards against a double-save: the normal
      // save above already fires when result.text is non-empty, so only persist
      // here when it was empty (the actual Verify-Responses/copilot case).
      const pendingReply = payload.pendingResponses.map((pr) => pr.message).join("\n\n");
      if (!resultWithCitations.trim() && pendingReply.trim() && ctx.conversationId && ctx.agentSlug && ctx.agentOrgId) {
        chatMessageRepository.create({
          conversationId: ctx.conversationId,
          agentSlug: ctx.agentSlug,
          userId: runOwnerId,
          orgId: ctx.agentOrgId,
          role: "assistant",
          content: pendingReply,
          status: "completed",
          ...(payload.reasoning ? { reasoning: payload.reasoning } : {}),
        }).catch((e) => log.warn("Failed to save pending-response assistant ChatMessage", { error: errMsg(e) }));
      }

      // Post pending write action approvals (e.g. spaces-memory-create) before returning
      const copilotPendingActions = (payload as { pendingActions?: Array<Record<string, unknown>> }).pendingActions;
      if (copilotPendingActions?.length) {
        let copilotApprovalCardsSent = 0;
        for (const action of copilotPendingActions) {
          const targetValidation = await pendingActionTargetValidation(action, ctx, token);
          if (targetValidation.error) {
            log.info(`[webhook/result] skipped write approval card tool=${String(action["tool"] ?? "")}: ${targetValidation.error}`);
            continue;
          }

          await postWriteApprovalAction({ action, ctx, token, targetValidation, runOwnerId });
          copilotApprovalCardsSent += 1;
        }
        log.info(`Copilot: posted ${copilotApprovalCardsSent}/${copilotPendingActions.length} write action approval(s)`);
      }

      // Pending-response delivery must not bypass workflow chaining. Keep this
      // before the persistent-copilot return so command/tool conditions observe
      // the completed run, while the normal post-processing path stays skipped.
      await dispatchAgentChain();

      // Don't delete session — copilot sessions persist for multi-turn
      return;
    }

    if (ctx.responseMode === "approval") {
      // Defensive guard: every Digital Twin approval result — including one with
      // no structured delivery — is handled by handleTwinApprovalResult above,
      // which returns before conversation processing. Kept fail-closed so an
      // approval run can never fall through to conversation-mode posting.
      clog.warn(`[webhook/result] approval path reached post-processing with no delivery — staying silent, session ${sessionId}`);
      await deleteSession(sessionId);
      return;
    } else {
      // ── Agent conversation mode: edit the progress placeholder in-place,
      // or post a new message if no placeholder exists ──
      // Bake the structured citation lookup into the message metadata so a
      // re-opened Spaces thread can render clickable citation chips WITHOUT
      // re-calling claw (the thread transcript is served straight from
      // Postgres, which the /messages sidebar path never touches). Mirrors what
      // the /messages API ships: a slimmed toolInvocations list (toolCallId +
      // Citation[]) plus a de-duplicated iconKey→data:URI map. Additive — the
      // inline `[clf-…#n]` tokens already live in `agentResult`.
      const threadCitationMeta = buildThreadCitationMeta(
        citationInvocations,
        resultWithCitations,
      );
      const convMetadata = {
        contentFormat: "markdown",
        ...runOriginMeta,
        ...(threadCitationMeta
          ? {
              clawCitations: threadCitationMeta.clawCitations,
              clawCitationIcons: threadCitationMeta.clawCitationIcons,
            }
          : {}),
      };
      const agentResult = cleanSpacesAnswer(resultWithCitations, {
        renderableToolCallIds: new Set(threadCitationMeta?.clawCitations.map((c) => c.toolCallId) ?? []),
        workingNoteStripped: true,
      });

      // Resolve the triggering human's Spaces session so prepareAgentResultForPosting
      // can do name → userId lookups for plain `@Name` mentions the LLM emitted
      // without brackets. Falls back to null on lookup failure — the prepare
      // function gracefully skips resolution when senderSpacesToken is absent.
      // The run's agent as its bot (its app token); null when
      // Spaces won't let it — same fallback as a missing session.
      const senderAuth = await resolveAgentSpacesAuth({
        clawAgentId: ctx.agentId ?? (await clawAgentIdForSlug(ctx.agentSlug, ctx.agentOrgId)),
        userId: ctx.senderSpacesUserId ?? ctx.senderId,
        workspaceId: ctx.workspaceId ?? null,
        caller: "webhook",
      });

      // Apply the 10K-char + attachment-count guards. When the result is
      // too long, this swaps the body for a stub + a PDF attachment, which
      // forces the multipart code path even when the original agent didn't
      // emit any attachments.
      // Bare @Name mentions are looked up as the posting agent in the run's workspace.
      const postingAgentId = ctx.agentId ?? (await clawAgentIdForSlug(ctx.agentSlug, ctx.agentOrgId));
      const postingWsId = senderAuth?.workspaceId ?? ctx.workspaceId
        ?? (ctx.spacesAppUserId ? await getSpacesUserWorkspaceId(ctx.spacesAppUserId) : null);
      const prepared = await prepareAgentResultForPosting(
        agentResult,
        payload.attachments as OutgoingAttachment[] | undefined,
        {
          ...(ctx.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
          ...(postingAgentId && postingWsId ? { clawAgentId: postingAgentId, workspaceId: postingWsId } : {}),
        },
      );

      if (draftCardIsTheReply) {
        log.info(`Agent ${ctx.agentSlug}: reply dropped — the create-agent draft card carries it, thread ${ctx.conversationId}`);
      } else if (prepared.attachments.length > 0) {
        const clawArtifacts = await liveArtifactsForPost(
          deliveredLiveArtifacts,
          prepared.attachments.map((att) => att.fileName),
        );
        const form = new FormData();
        for (const att of prepared.attachments) {
          const buffer = Buffer.from(att.data, "base64");
          const blob = new Blob([buffer], { type: att.mimeType });
          form.append("files", blob, att.fileName);
        }
        form.append("channelId", ctx.channelId);
        form.append("conversationId", ctx.conversationId);
        form.append("userId", ctx.spacesAppUserId);
        form.append("markdownText", prepared.text);
        form.append(
          "metadata",
          JSON.stringify(clawArtifacts.length > 0 ? { ...convMetadata, clawArtifacts } : convMetadata),
        );
        try {
          await spacesAppFetchMultipart("/files/filesUpload", form, token);
          const postedNames = prepared.attachments.map((att) => att.fileName);
          void persistedFiles
            .then((files) => markFilesPostedToThread(files, postedNames))
            .catch((err) => log.warn("Failed to mark files posted to the thread", { error: errMsg(err) }));
          log.info(
            `Agent ${ctx.agentSlug}: replied with ${prepared.attachments.length} attachment(s)` +
            (agentResult.length > MAX_MESSAGE_CHARS ? ` (PDF fallback, original ${agentResult.length} chars)` : ""),
          );
        } catch (err) {
          // The attachment upload (Spaces /files/filesUpload) failed — do NOT
          // drop the whole reply. Fall back to posting the text answer via
          // /chat/postMessage so the user still gets the response; only the
          // file couldn't be delivered. (Common when Spaces' file storage is
          // unavailable, e.g. GCS unauthenticated.)
          log.warn(
            `Attachment upload failed for ${ctx.agentSlug} — falling back to text-only reply`,
            { error: errMsg(err) },
          );
          const fileNote = `_Couldn't attach ${prepared.attachments.length} file(s) (upload failed)._`;
          const fallbackText = prepared.text?.trim()
            ? `${prepared.text}\n\n${fileNote}`
            : `${fileNote} Please try again.`;
          await postAgentMessage(
            { spacesAppUserId: ctx.spacesAppUserId, bot: token },
            {
              channelId: ctx.channelId,
              conversationId: ctx.conversationId,
              markdownText: fallbackText,
              metadata: convMetadata,
            }
          );
          log.info(`Agent ${ctx.agentSlug}: posted text-only fallback after attachment upload failure in thread ${ctx.conversationId}`);
        }
      } else {
        // Placeholder path: if we have the placeholder messageId, edit it with the final
        // result so the same message transitions from "working..." to the answer.
        // On any update failure, fall through to a fresh postMessage so the user
        // never goes without the final answer. (Long-result case never reaches
        // here — prepared.attachments is non-empty above whenever the original
        // body exceeded the cap, so updateMessage only ever sees safe-length text.)
        let posted = false;
        if (!USE_EPHEMERAL_PROGRESS && ctx.progressMessageId) {
          try {
            await spacesAppFetch("/chat/updateMessage", {
              messageId: ctx.progressMessageId,
              markdownText: prepared.text,
              userId: ctx.spacesAppUserId,
              metadata: convMetadata,
            }, token);
            log.info(`Updated placeholder ${ctx.progressMessageId} with final result for ${ctx.agentSlug}`);
            posted = true;
          } catch (err) {
            log.warn("Failed to update placeholder with final result — falling back to fresh post", { error: errMsg(err) });
          }
        }
        if (!posted) {
          log.info(`Posting result: channelId=${ctx.channelId} conversationId=${ctx.conversationId} resultLen=${prepared.text.length} userId=${ctx.spacesAppUserId}`);
          await postAgentMessage(
            { spacesAppUserId: ctx.spacesAppUserId, bot: token },
            {
              channelId: ctx.channelId,
              // Channel-bound, thread-less runs (API/event-triggered) carry an
              // empty conversationId. Sending "" explicitly fails Spaces'
              // ChannelValidationSchema (conversationId is .min(1).optional() —
              // "" is a string, not undefined, so it trips .min(1) → 400
              // "Validation error"). Omit it when empty so Spaces treats the post
              // as a top-level channel message and creates a fresh thread.
              ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
              markdownText: prepared.text,
              metadata: convMetadata,
            }
          );
          log.info(`Agent ${ctx.agentSlug}: replied in thread ${ctx.conversationId}`);
        }
      }

      // ── /goal relooper hook ─────────────────────────────────────────────
      // Only fires in conversation mode (we're inside the `else` branch from
      // line 1932), and only on successful turns. If an ActiveGoal exists for
      // this conversation, the relooper records the turn, asks the boss judge
      // whether the goal is met, and either terminates or refires claw with
      // the stashed runPayload + relooper task template.
      //
      // Copilot-mode agents (Xyne Doctor, PR Rules Miner, etc.) terminate via
      // the `respond-to-user` tool — claw sends `result: ""` and the actual
      // turn content in `pendingResponses`. Fall back to those when result is
      // empty so the goalkeeper still runs for copilot agents.
      const turnText =
        (typeof payload.result === "string" && payload.result.trim().length > 0)
          ? payload.result
          : ((payload.pendingResponses ?? [])
              .map((r) => r.message ?? "")
              .join("\n\n")
              .trim());
      if (payload.status === "completed" && turnText.length > 0) {
        try {
          // Surface attachment metadata (filename + mime + size only — NOT
          // the base64 data) to the boss judge so artefact goals like
          // "produce an HTML report" don't get false-failed on the judge's
          // text-only view of the turn. Computing here keeps the per-attachment
          // base64 work out of the judge path.
          const turnAttachments = (payload.attachments ?? []).map((a) => ({
            fileName: a.fileName,
            mimeType: a.mimeType,
            sizeBytes: typeof a.data === "string"
              // base64 → bytes: ceil(len * 3/4), minus padding "="s
              ? Math.max(0, Math.floor(a.data.length * 3 / 4) - countTrailingBase64Padding(a.data))
              : 0,
          }));
          const decision = await recordTurnAndDecide({
            conversationId: ctx.conversationId,
            agentSlug: ctx.agentSlug ?? "",
            lastTurnResult: turnText,
            ...(turnAttachments.length > 0 ? { attachmentsThisTurn: turnAttachments } : {}),
          });
          if (decision.kind === "terminated") {
            await postAgentMessage(
              { spacesAppUserId: ctx.spacesAppUserId, bot: token },
              {
                channelId: ctx.channelId,
                conversationId: ctx.conversationId,
                markdownText: decision.replyToUser,
                metadata: { contentFormat: "markdown" },
              }
            ).catch(() => {});
            log.info(`[goal] terminated for conv ${ctx.conversationId}: ${decision.reason}`);
          } else if (decision.kind === "continue") {
            // Per-turn "Turn N/M — reason" rides the ephemeral progress spinner
            // (same surface as tool calls), not a new chat message — only the
            // terminal outcome above is posted permanently.
            await postGoalPhase(
              { sessionId, conversationId: ctx.conversationId, channelId: ctx.channelId, agentSlug: ctx.agentSlug, spacesAppUserId: ctx.spacesAppUserId, bot: token },
              decision.replyToUser,
            );
            // Refire claw's /run with the stashed dispatch payload as the
            // next loop turn: it continues the run the user approved, and the
            // data plane writes the turn's text from `decision.nextTurn` (the
            // task below is only claw-auth's label for its records). claw mints
            // a fresh sessionId; the result callback will route back here and
            // feed the next iteration. No await on the actual run completion —
            // claw ACKs immediately with the sessionId, work happens async.
            const refire: Record<string, unknown> = {
              ...(decision.runPayload as Record<string, unknown>),
              task: `/goal ${decision.nextTurn.turn}`,
              // The first turn's command and compaction belong to that turn only.
              compactBeforeRun: undefined,
            };
            if (typeof refire["orgId"] !== "string" || !refire["orgId"]) refire["orgId"] = ctx.agentOrgId;
            const refireUserId = refire["userId"];
            // The first turn's signature is never sent again (data-plane.ts approvedRunIn).
            // The goal keeps the thread's slot only once its next turn has started: else the finally
            // below frees it for whoever is waiting.
            const next = typeof refireUserId === "string" && refireUserId && refire["orgId"]
              ? await runFor(refire, { userId: refireUserId, goalTurn: decision.nextTurn })
                  .catch((err: unknown) => ({ ok: false as const, status: 0, error: errMsg(err) }))
              : { ok: false as const, status: 400, error: "the goal names no user or org" };
            if (next.ok) {
              goalContinues = true;
              log.info(`[goal] continuing for conv ${ctx.conversationId}`);
            } else {
              // Left active, the person's next message would be judged as this turn.
              log.warn("[goal] refire failed — ending the goal", { status: next.status, error: next.error });
              await activeGoalRepository.terminate(ctx.conversationId, "failed", "next_turn_not_started");
              if (USE_EPHEMERAL_PROGRESS) await clearSpacesAgentProgress(sessionId, ctx);
              await postAgentMessage(
                { spacesAppUserId: ctx.spacesAppUserId, bot: token },
                { channelId: ctx.channelId, conversationId: ctx.conversationId, markdownText: GOAL_NOT_CONTINUED, metadata: { contentFormat: "markdown" } },
              ).catch(() => {});
            }
          }
        } catch (err) {
          log.warn("[goal] relooper hook errored — leaving goal in current state", {
            error: errMsg(err),
          });
        }
      }
    }

    // ── Post question buttons in thread ──
    const pendingQuestions = (payload as { pendingQuestions?: Array<{ questionId: string; questions?: import("xyne-claw-shared").UserQuestion[]; question?: string; options?: string[] }> }).pendingQuestions;
    if (pendingQuestions?.length) {
      let postedQuestionSets = 0;
      for (const q of pendingQuestions) {
        const questions = q.questions?.length ? q.questions : q.question && q.options?.length ? [{ id: "q1", question: q.question, type: "single_choice" as const, options: q.options }] : undefined;
        if (!questions) continue;
        const posted = await renderUiWidget(sessionId, {
          id: `question:${q.questionId}`,
          type: "question",
          operation: "create",
          payload: { questionId: q.questionId, questions },
        }, ctx.conversationId, ctx.agentSlug, ctx);
        if (posted) postedQuestionSets += 1;
      }
      log.info(`Delivered ${postedQuestionSets} question set fallback(s) in thread ${ctx.conversationId}`);
    }

    // ── Post /goal suggestion FlowUI card in thread ──
    // Set by the suggest-goal tool in claw when the agent has
    // config.suggestGoal=true. Renders a one-button FlowUI card — tapping
    // hits /claw/api/v1/flow/action with actionType="start-goal" which
    // dispatches the same flow as a user typing /goal <condition>.
    // Condition rides in flowJSON.data (not the rendered rationale) so
    // multi-paragraph goals don't bloat the user-visible message. The card
    // collapses to a confirmation line after tap via replaceFlowCardWithText.
    const goalSuggestion = payload.pendingGoalSuggestion;
    if (goalSuggestion && goalSuggestion.condition?.trim() && goalSuggestion.rationale?.trim()) {
      const safeCondition = normalizeGoalCondition(goalSuggestion.condition);
      const safeRationale = goalSuggestion.rationale.replace(/\r?\n/g, " ").slice(0, 400);
      if (!safeCondition) {
        log.warn("Skipped /goal suggestion with invalid condition");
      } else {
        const goalAgentSlug = ctx.agentSlug ?? "";
        const goalSpacesAppId = ctx.spacesAppId ?? "";
        const actionNonce = crypto.randomUUID();
        const issuedAt = Date.now();
        const { signAction } = await import("./mcp.js");
        const goalActionPayload = {
          actionType: "start-goal",
          actionId: "start-goal",
          condition: safeCondition,
          agentSlug: goalAgentSlug,
          spacesAppId: goalSpacesAppId,
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          userId: ctx.senderId,
          actionNonce,
          issuedAt,
        };
        const goalFlow = withSpacesAppId(buildGoalSuggestionFlow(safeRationale, {
          condition: safeCondition,
          agentSlug: goalAgentSlug,
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          userId: ctx.senderId,
        }), goalSpacesAppId);
        goalFlow.data = {
          ...(goalFlow.data ?? {}),
          actionNonce,
          issuedAt,
          signature: signAction(goalActionPayload),
        };
        await spacesAppFetch("/chat/postMessage", {
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          flow: goalFlow,
          userId: ctx.spacesAppUserId,
        }, token).catch((err) => {
          log.warn("Failed to post /goal suggestion FlowUI card", {
            error: errMsg(err),
          });
        });
        log.info(`Posted /goal suggestion in thread ${ctx.conversationId}`);
      }
    }

    // ── Send approval DMs for pending write actions (HITL) ──
    const pendingActionsPayload = (payload as { pendingActions?: Array<Record<string, unknown>> }).pendingActions;
    if (pendingActionsPayload?.length) {
      let approvalCardsSent = 0;
      for (const action of pendingActionsPayload) {
        // Reuse the validation computed for the footer above so the message and
        // the card can never disagree; fall back only if it wasn't classified
        // (e.g. a non-completed status path that skipped the footer).
        const targetValidation =
          pendingActionValidation.get(action) ?? (await pendingActionTargetValidation(action, ctx, token));
        if (targetValidation.error) {
          log.info(`[webhook/result] skipped write approval card tool=${String(action["tool"] ?? "")}: ${targetValidation.error}`);
          continue;
        }

        await postWriteApprovalAction({ action, ctx, token, targetValidation, runOwnerId });
        approvalCardsSent += 1;
      }

      log.info(`Sent ${approvalCardsSent}/${pendingActionsPayload.length} write action approval(s) to ${ctx.senderId}`);
    }

    await dispatchAgentChain();
  } catch (err) {
    // Include enough context to diagnose env-mismatch / token / channel
    // issues from logs alone. Earlier the catch only surfaced `err.message`,
    // which didn't tell us whether the failure was openDm, postMessage,
    // updateMessage, or a token issue — and the relevant identifiers (which
    // workspace, which agent, which mode) were left implicit. Add them.
    log.error("Failed to send result", {
      error: errMsg(err),
      stack: err instanceof Error ? err.stack?.split("\n").slice(0, 3).join(" | ") : undefined,
      sessionId,
      agentSlug: ctx?.agentSlug,
      responseMode: ctx?.responseMode,
      channelId: ctx?.channelId,
      conversationId: ctx?.conversationId,
      mentionedUserId: ctx?.mentionedUserId,
      spacesAppId: ctx?.spacesAppId,
      hasToken: Boolean(ctx?.bot),
      resultLength: resultWithCitations.length,
    });
  }
  } finally {
    if (dedupReleaseConversationId && dedupReleaseAgentSlug) {
      try {
        const redis = redisService.getConnection();
        await redis.del(automationRunDedupKey(dedupReleaseConversationId, dedupReleaseAgentSlug));
      } catch {
        // Best-effort cleanup; the ingress key also has a TTL.
      }
    }
    if (resultConversationId && resultAgentSlug && !goalContinues && !experimentContinues && !skipQueueDrain) {
      await drainNextQueued(resultConversationId, resultAgentSlug, undefined, resultUserScope || undefined).catch(() => {});
    }
    scheduleAgentRunQueueDrain();
  }
}

// ── Plan card render (todo-write → ui-widget progress event) ────────────────
// Post the live todo checklist once, then updateMessage it IN PLACE on every
// subsequent todo-write. Renders are serialized per session so a burst of
// todo-writes can't double-post the card before planMessageId is stored.
const planRenderQueue = new Map<string, Promise<void>>();

async function doRenderPlanCard(
  sessionId: string,
  todos: Todo[],
  conversationId?: string | null,
  agentSlug?: string | null,
): Promise<void> {
  // Resolve via the SAME robust path every other /webhook/progress branch uses
  // (sessionId → recovery → conversationId+agentSlug conv-index), not a bare
  // getSession(sessionId). Plan mode splits work across Turn-1 and Turn-2
  // sessions and seeds planMessageId on the Turn-2 session only after dispatch;
  // the conv-index still carries planMessageId (from Turn 1 or Turn 2), so a
  // first-todo-write that races the seed still updates the SAME card instead of
  // being dropped by a momentary getSession miss.
  const ctx = await resolveSessionContext(sessionId, conversationId ?? null, agentSlug ?? null);
  if (!ctx || ctx.responseMode !== "conversation" || !ctx.channelId || !ctx.bot) return;

  // Per-agent opt-out (agent.config.postTodos === false): suppress the live
  // plan/todo card in the Spaces thread for agents whose owner turned this off.
  // Absent/true preserves the default (post), so existing agents are unchanged.
  // This is the ONE choke point every plan ui-widget funnels through
  // (the runtime todo-write tool, run.ts onPlan, consume-claw-stream), so a
  // single guard here covers every emitter and every dispatch surface. Read
  // fresh from the agent row (a PK lookup) — mirrors how memoryEnabled is
  // consumed at the point of use, and lets a mid-run config change take effect.
  if (ctx.agentId) {
    const cfgRow = await prisma.agent
      .findUnique({ where: { id: ctx.agentId }, select: { config: true } })
      .catch(() => null);
    if ((cfgRow?.config as { postTodos?: boolean } | null)?.postTodos === false) return;
  }

  // Deterministic per-conversation plan facts, written BEFORE Turn 2 dispatched
  // (so they're present even for the first todo-write): whether the plan was
  // auto-approved (chip), and the whitelist of approved todo titles (reject
  // filter). Absent for auto-mode agents (no approval), so those are untouched.
  const execMeta = await getPlanExecMeta(
    ctx.conversationId ?? conversationId ?? "",
    ctx.agentSlug ?? agentSlug ?? "",
  ).catch(() => null);

  // Reject filter: keep ONLY todos the user approved (matched by normalized
  // title — Turn 2's model regenerates ids). A re-added rejected/hallucinated
  // todo is dropped so it can never render; falls back to unfiltered only if the
  // whitelist matched nothing (titles diverged entirely) to avoid a blank card.
  const renderTodos = execMeta?.approvedTitles?.length
    ? filterToApprovedTitles(todos, execMeta.approvedTitles)
    : todos;
  if (renderTodos.length !== todos.length) {
    clog.info(
      `[plan] reject-filter: ${todos.length} → ${renderTodos.length} todos (dropped non-approved) conv=${ctx.conversationId}`,
    );
  }

  // Snapshot exactly what this card is about to show. Nothing else records the
  // todo list, so this is what reconcileStalePlanTodos reads at run end to find
  // a step the agent left `in_progress` and never closed.
  const snapConversationId = ctx.conversationId ?? conversationId ?? "";
  const snapAgentSlug = ctx.agentSlug ?? agentSlug ?? "";
  if (snapConversationId && snapAgentSlug) {
    await setPlanLastTodos(snapConversationId, snapAgentSlug, renderTodos).catch(() => {});
  }

  // Live todo cards are always in execution (auto mode). Pick the phase so the
  // PlanNode renders the executing/done layout (buildPlanFlow maps the internal
  // Todo status → the component's exec status). Once every todo is
  // completed/failed the card flips to the terminal 'done' layout.
  const allDone =
    renderTodos.length > 0 && renderTodos.every((t) => t.status === "completed" || t.status === "failed");
  const phase = allDone ? "done" : "executing";
  // Auto-approved chip: read from the durable exec meta (deterministic; not the
  // racy Turn-2 session flag) so a trivial plan's card shows "Auto-approved" on
  // every render including the first.
  const flow = buildPlanFlow(renderTodos, {
    // Preserve the approved plan's real title/desc across Turn 2 updates instead
    // of overwriting them with the generic "Plan" (execMeta is set at approve/
    // trivial time). Falls back to "Plan" for auto-mode cards (no plan approval).
    title: execMeta?.title?.trim() || "Plan",
    ...(execMeta?.desc ? { desc: execMeta.desc } : {}),
    // Preserve the detailed markdown plan across every live todo-write render so
    // the expanded view keeps its document as the plan executes.
    ...(execMeta?.document ? { document: execMeta.document } : {}),
    phase,
    ...(execMeta?.autoApproved ? { autoApproved: true } : {}),
    ...(execMeta?.approvedByName ? { approvedBy: execMeta.approvedByName } : {}),
    // Preserve the ONE-TIME approve timestamp across every live update (never
    // re-stamped per render), so the audit footer's "· <time>" stays stable.
    ...(execMeta?.approvedAt ? { approvedAt: execMeta.approvedAt } : {}),
  });
  if (!ctx.planMessageId) {
    // postMessage takes the partial `flow` field; chatController wraps it.
    // Include conversationId so the card lands IN THE THREAD (channelId alone
    // posts to the channel root) — mirrors the result-handler reply targeting.
    const resp = (await spacesAppFetch(
      "/chat/postMessage",
      { channelId: ctx.channelId, conversationId: ctx.conversationId, flow, userId: ctx.spacesAppUserId },
      ctx.bot,
    )) as { messageId?: string; id?: string; data?: { messageId?: string; id?: string } };
    const messageId = resp?.messageId ?? resp?.id ?? resp?.data?.messageId ?? resp?.data?.id;
    if (messageId) await setSession(sessionId, { ...ctx, planMessageId: messageId });
  } else {
    // updateMessage takes the full `flowJSON` field; needs channelId for
    // validateChannelAccessForPost.
    await spacesAppFetch(
      "/chat/updateMessage",
      { messageId: ctx.planMessageId, flowJSON: flow, userId: ctx.spacesAppUserId, channelId: ctx.channelId },
      ctx.bot,
    );
  }
}

function renderPlanCard(
  sessionId: string,
  todos: Todo[],
  conversationId?: string | null,
  agentSlug?: string | null,
): Promise<void> {
  const prev = planRenderQueue.get(sessionId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => doRenderPlanCard(sessionId, todos, conversationId, agentSlug));
  planRenderQueue.set(sessionId, next);
  void next.finally(() => {
    if (planRenderQueue.get(sessionId) === next) planRenderQueue.delete(sessionId);
  });
  return next;
}

/**
 * Run-end reconciliation for the live plan card.
 *
 * A todo only leaves `in_progress` when the NEXT todo-write arrives. If the run
 * ends without one — the model forgot to close the last step, or the run died
 * mid-step — the card keeps rendering that row as `running`, so the user watches
 * a spinner that can never resolve on a run that is definitively over.
 *
 * Those rows are reset to `pending`, NOT `completed`. The run ended without ever
 * telling us the step succeeded, so marking it done would be inventing a result,
 * and a false ✓ is the one outcome the user can't tell apart from a real one.
 * `pending` also deliberately keeps the card out of the terminal 'done' phase
 * (which needs every todo completed/failed), so the header stays "Approved"
 * rather than claiming "Completed" over work that never finished.
 *
 * `failed` was the other candidate and is worse: it asserts the step broke,
 * which is equally unverified, and it reads as an error the user should act on.
 * Not-confirmed is the honest state, and `pending` is the only status that says
 * that without also making a claim.
 */
async function reconcileStalePlanTodos(
  sessionId: string,
  conversationId: string | null,
  agentSlug: string | null,
): Promise<void> {
  if (!conversationId || !agentSlug) return;
  // Drain any todo-write render still queued for this session BEFORE reading the
  // snapshot. Reading first would capture the previous render's list and then
  // re-render it on top of the newer one, reverting a status the agent did
  // legitimately write in its final tick.
  await (planRenderQueue.get(sessionId) ?? Promise.resolve()).catch(() => {});
  const last = await getPlanLastTodos(conversationId, agentSlug).catch(() => null);
  if (!last?.length) return;
  const stalled = last.filter((t) => t.status === "in_progress").length;
  if (stalled === 0) {
    // Card already settled itself — drop the snapshot so it can't be re-applied
    // to a later run in this thread.
    await clearPlanLastTodos(conversationId, agentSlug).catch(() => {});
    return;
  }
  const reconciled: Todo[] = last.map((t) =>
    t.status === "in_progress" ? { ...t, status: "pending" as const } : t,
  );
  clog.info(
    `[plan] run ended with ${stalled} step(s) still in_progress — resetting to pending conv=${conversationId} agent=${agentSlug}`,
  );
  // Goes through the SAME serialized queue as every todo-write render, so it
  // lands after any render still in flight instead of racing it.
  await renderPlanCard(sessionId, reconciled, conversationId, agentSlug);
  await clearPlanLastTodos(conversationId, agentSlug).catch(() => {});
}

// ── PR card render (create/merge PR subagent tool → kind:"pr" progress) ─────
// A github/bitbucket/gitlab subagent's create_pull_request / merge_pull_request
// tool fires a kind:"pr" progress event carrying a canonical, provider-neutral
// PR fact. We post ONE card per PR (keyed by a deterministic screenId) the first
// time, then updateMessage the SAME card in place as its status advances. Only
// conversation mode (a Spaces thread) has a surface — DM/approval runs are
// skipped. Renders are serialized per session so two PR events can't race the
// message-id write. Best-effort; never blocks the /progress ack.
interface PrProgressInput {
  provider: PrProvider;
  status: PrStatus;
  title: string;
  url?: string;
  desc?: string;
  ticketId?: string;
  number?: string | number;
  repo?: string;
}

const PR_PROVIDERS = new Set<PrProvider>(["github", "bitbucket", "gitlab", "other"]);
const PR_STATUSES = new Set<PrStatus>(["created", "merged", "reverted", "deleted", "declined"]);

/** Validate + coerce the untrusted wire `pr` payload into a typed fact, or null. */
function coercePrInput(raw: unknown): PrProgressInput | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const { provider, status, title } = o as { provider?: unknown; status?: unknown; title?: unknown };
  if (typeof provider !== "string" || !PR_PROVIDERS.has(provider as PrProvider)) return null;
  if (typeof status !== "string" || !PR_STATUSES.has(status as PrStatus)) return null;
  if (typeof title !== "string" || !title.trim()) return null;
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() ? v.trim() : undefined;
  const out: PrProgressInput = {
    provider: provider as PrProvider,
    status: status as PrStatus,
    title: title.trim(),
  };
  const url = str(o["url"]);
  if (url) out.url = url;
  const desc = str(o["desc"]);
  if (desc) out.desc = desc;
  const ticketId = str(o["ticketId"]);
  if (ticketId) out.ticketId = ticketId;
  const repo = str(o["repo"]);
  if (repo) out.repo = repo;
  const number = o["number"];
  if (typeof number === "string" && number.trim()) out.number = number.trim();
  else if (typeof number === "number" && Number.isFinite(number)) out.number = number;
  return out;
}

const prRenderQueue = new Map<string, Promise<void>>();

async function doRenderPrCard(
  sessionId: string,
  pr: PrProgressInput,
  conversationId?: string | null,
  agentSlug?: string | null,
): Promise<void> {
  // Same robust resolution every /webhook/progress branch uses (sessionId →
  // recovery → conv-index), so a refired run that minted a fresh sessionId still
  // lands the card in the right thread.
  const ctx = await resolveSessionContext(sessionId, conversationId ?? null, agentSlug ?? null);
  if (!ctx || ctx.responseMode !== "conversation" || !ctx.channelId || !ctx.bot) {
    clog.warn(
      `[pr-card] skipping render for ${sessionId}: ctx=${ctx ? "yes" : "MISSING"} ` +
        `responseMode=${ctx?.responseMode ?? "?"} channelId=${ctx?.channelId ? "yes" : "MISSING"} ` +
        `bot=${ctx?.bot ? "yes" : "MISSING"} (conv=${conversationId ?? "?"} agent=${agentSlug ?? "?"})`,
    );
    return;
  }

  // Deterministic screenId keyed on PR identity — same PR ⇒ same card across
  // status transitions (created → merged / …). Must match buildPrFlow's own
  // derivation, so pass it explicitly to both the id map and the builder.
  const identity: { provider: PrProvider; repo?: string; number?: string | number; url?: string } = {
    provider: pr.provider,
  };
  if (pr.repo) identity.repo = pr.repo;
  if (pr.number !== undefined) identity.number = pr.number;
  if (pr.url) identity.url = pr.url;
  const screenId = prScreenId(identity);

  const flow = buildPrFlow(
    {
      provider: pr.provider,
      status: pr.status,
      title: pr.title,
      ...(pr.url ? { url: pr.url } : {}),
      ...(pr.desc ? { desc: pr.desc } : {}),
      ...(pr.ticketId ? { ticketId: pr.ticketId } : {}),
    },
    {
      screenId,
      data: {
        agentSlug: ctx.agentSlug,
        conversationId: ctx.conversationId,
        channelId: ctx.channelId,
      },
    },
  );

  const existing = ctx.prMessageIds?.[screenId];
  let renderedMessageId: string | undefined = existing;
  if (!existing) {
    clog.info(
      `[pr-card] posting NEW card screenId=${screenId} provider=${pr.provider} status=${pr.status} conv=${ctx.conversationId}`,
    );
    // postMessage takes the partial `flow` field; chatController wraps it.
    // conversationId lands the card IN THE THREAD (channelId alone hits root).
    const resp = (await spacesAppFetch(
      "/chat/postMessage",
      { channelId: ctx.channelId, conversationId: ctx.conversationId, flow, userId: ctx.spacesAppUserId },
      ctx.bot,
    )) as { messageId?: string; id?: string; data?: { messageId?: string; id?: string } };
    const messageId = resp?.messageId ?? resp?.id ?? resp?.data?.messageId ?? resp?.data?.id;
    if (messageId) {
      renderedMessageId = messageId;
      clog.info(`[pr-card] posted card screenId=${screenId} messageId=${messageId}`);
      // Merge into the FRESHEST session so we don't clobber a concurrently-set
      // planMessageId or another PR's id.
      const fresh = (await getSession(sessionId).catch(() => null)) ?? ctx;
      await setSession(sessionId, {
        ...fresh,
        prMessageIds: { ...(fresh.prMessageIds ?? {}), [screenId]: messageId },
      }).catch(() => {});
    } else {
      clog.warn(`[pr-card] postMessage returned no messageId for screenId=${screenId} — resp=${JSON.stringify(resp)?.slice(0, 200)}`);
    }
  } else {
    clog.info(`[pr-card] updating card in place screenId=${screenId} messageId=${existing} → status=${pr.status}`);
    // updateMessage takes the full `flowJSON` field; needs channelId for
    // validateChannelAccessForPost.
    await spacesAppFetch(
      "/chat/updateMessage",
      { messageId: existing, flowJSON: flow, userId: ctx.spacesAppUserId, channelId: ctx.channelId },
      ctx.bot,
    );
  }

  // ── Durable binding (COMPLEMENTS the Redis fast path above) ───────────────
  // Persist where this PR card lives + the agent that posted it, keyed by the
  // deterministic screenId and (for webhook lookup) the normalized PR URL. An
  // inbound GitHub/Bitbucket webhook that fires after this session's SessionContext
  // is gone reads this to update this card in place. Best-effort — a binding failure
  // must never break the render, and a missing URL just means the webhook can't
  // find it (we log so that's visible). We store the card-rebuild fields in
  // `data` so the webhook renders an identical card with the new status.
  try {
    // Empty-after-normalize (e.g. a protocol-only URL) MUST be stored as null,
    // never "" — a webhook lookup by a real URL could never match "", and an ""
    // key could spuriously collide across PRs.
    const normalizedUrl = pr.url ? normalizePrUrl(pr.url) : "";
    const externalKey = normalizedUrl || null;
    if (!externalKey) {
      clog.warn(
        `[pr-card] binding has no usable PR url (screenId=${screenId}) — webhook status updates won't find this card`,
      );
    }
    const bindingData: Record<string, unknown> = { provider: pr.provider, title: pr.title };
    if (pr.url) bindingData["url"] = pr.url;
    if (pr.ticketId) bindingData["ticketId"] = pr.ticketId;
    if (pr.desc) bindingData["desc"] = pr.desc;
    if (pr.repo) bindingData["repo"] = pr.repo;
    if (pr.number !== undefined) bindingData["number"] = pr.number;
    await upsertWidgetBinding({
      orgId: ctx.agentOrgId ?? "",
      kind: "pr",
      screenId,
      externalKey,
      conversationId: ctx.conversationId,
      channelId: ctx.channelId,
      messageId: renderedMessageId ?? null,
      spacesAppId: ctx.spacesAppId,
      spacesAppUserId: ctx.spacesAppUserId,
      agentSlug: ctx.agentSlug ?? null,
      status: pr.status,
      data: bindingData,
    });
  } catch (e) {
    clog.warn(
      `[pr-card] upsertWidgetBinding failed for screenId=${screenId}:`,
      e instanceof Error ? e.message : e,
    );
  }
}

function renderPrCard(
  sessionId: string,
  pr: PrProgressInput,
  conversationId?: string | null,
  agentSlug?: string | null,
): Promise<void> {
  const prev = prRenderQueue.get(sessionId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(() => doRenderPrCard(sessionId, pr, conversationId, agentSlug));
  prRenderQueue.set(sessionId, next);
  void next.finally(() => {
    if (prRenderQueue.get(sessionId) === next) prRenderQueue.delete(sessionId);
  });
  return next;
}

// ── POST /webhook/pr-event — inbound git-host PR status change (from Spaces) ─
//
// The MAIN backend receives + HMAC-verifies the GitHub / Bitbucket webhook and
// forwards a normalized PR fact HERE (fire-and-forget, Spaces service assertion). We look up the
// durable AgentWidgetBinding for this PR by its normalized URL and — only if an
// agent originally posted a card for it — move THAT card to the new status in
// place (same screenId, updateMessage on the bound messageId): one evolving card
// per PR, as pr-flow.ts lays out. A fresh card is posted only when there is
// nothing to update (no bound message, or it was deleted). No binding ⇒ this PR
// wasn't created by an agent in a Spaces thread ⇒ 200 no-op (mirrors the
// backend's "not created by Xyne → ignore"). Dedupe on the last-rendered status +
// title so provider re-delivery (or an in-session merge already rendered live)
// is a no-op. Serialized per PR URL. Best-effort; the ack is immediate.
interface PrEventInput {
  provider: PrProvider;
  status: PrStatus;
  prUrl: string;
  number?: string | number;
  repo?: string;
  /** Current PR title; absent from older senders, in which case the card keeps its own. */
  title?: string;
}

function coercePrEventInput(raw: unknown): PrEventInput | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const provider = o["provider"];
  const status = o["status"];
  const prUrl = o["prUrl"] ?? o["url"];
  if (typeof provider !== "string" || !PR_PROVIDERS.has(provider as PrProvider)) return null;
  if (typeof status !== "string" || !PR_STATUSES.has(status as PrStatus)) return null;
  if (typeof prUrl !== "string" || !prUrl.trim()) return null;
  const out: PrEventInput = {
    provider: provider as PrProvider,
    status: status as PrStatus,
    prUrl: prUrl.trim(),
  };
  const repo = o["repo"];
  if (typeof repo === "string" && repo.trim()) out.repo = repo.trim();
  const number = o["number"];
  if (typeof number === "string" && number.trim()) out.number = number.trim();
  else if (typeof number === "number" && Number.isFinite(number)) out.number = number;
  const title = o["title"];
  if (typeof title === "string" && title.trim()) out.title = title.trim();
  return out;
}

type PrEventOutcome = { outcome: "updated" | "posted" } | { outcome: "skipped"; reason: string };

async function syncWebhookPrCard(ev: PrEventInput): Promise<PrEventOutcome> {
  const binding = await findPrBindingByUrl(ev.prUrl);
  if (!binding) return { outcome: "skipped", reason: "no-binding" };

  const cardData = readPrBindingData(binding);
  if (!cardData) return { outcome: "skipped", reason: "binding-missing-card-data" };
  const title = ev.title ?? cardData.title;
  if (binding.status === ev.status && title === cardData.title) {
    return { outcome: "skipped", reason: "dedup-same-status" };
  }

  const agentRow = await agentRepository.findBySpacesAppId(binding.spacesAppId);
  if (!agentRow) return { outcome: "skipped", reason: "agent-unresolved" };
  // Defense-in-depth org isolation: the agent resolved from the binding's OWN
  // spacesAppId must belong to the binding's org. They agree by construction
  // (both captured from one SessionContext at card-creation), so a mismatch
  // means corrupted/tampered state — never post another org's bot into this
  // thread. Only enforced when both orgs are known (a binding written when
  // ctx.agentOrgId was absent stores ""), so a legit empty-org binding still
  // renders.
  if (binding.orgId && agentRow.orgId && binding.orgId !== agentRow.orgId) {
    clog.warn(
      `[webhook/pr-event] org mismatch binding.org=${binding.orgId} agent.org=${agentRow.orgId} (spacesAppId=${binding.spacesAppId}) — skipping`,
    );
    return { outcome: "skipped", reason: "org-mismatch" };
  }
  // Bindings carry no workspace: the agent's single workspace is used (an agent
  // in several workspaces is skipped rather than posting into the wrong one).
  const bot: BotRef = { clawAgentId: agentRow.id, workspaceId: null };
  const userId = await botUserIdFor(bot);
  if (!userId) return { outcome: "skipped", reason: "no-bot-user" };

  // The binding's own screenId, so the card reconciles onto the agent's original.
  const flow = buildPrFlow(
    {
      provider: cardData.provider as PrProvider,
      status: ev.status,
      title,
      ...(cardData.url ? { url: cardData.url } : {}),
      ...(cardData.desc ? { desc: cardData.desc } : {}),
      ...(cardData.ticketId ? { ticketId: cardData.ticketId } : {}),
    },
    {
      screenId: binding.screenId,
      data: {
        ...(binding.agentSlug ? { agentSlug: binding.agentSlug } : {}),
        conversationId: binding.conversationId,
        channelId: binding.channelId,
        source: "webhook",
      },
    },
  );

  let outcome: "updated" | "posted" = "updated";
  let messageId = binding.messageId ?? undefined;
  if (messageId) {
    try {
      // updateMessage takes the full `flowJSON`; channelId is for validateChannelAccessForPost.
      await spacesAppFetch(
        "/chat/updateMessage",
        { messageId, flowJSON: flow, userId, channelId: binding.channelId },
        bot,
      );
    } catch (e) {
      clog.warn(
        `[webhook/pr-event] in-place update of ${messageId} failed, posting a new card:`,
        e instanceof Error ? e.message : e,
      );
      messageId = undefined;
    }
  }
  if (!messageId) {
    outcome = "posted";
    const resp = (await spacesAppFetch(
      "/chat/postMessage",
      { channelId: binding.channelId, conversationId: binding.conversationId, flow, userId },
      bot,
    )) as { messageId?: string; id?: string; data?: { messageId?: string; id?: string } };
    messageId = resp?.messageId ?? resp?.id ?? resp?.data?.messageId ?? resp?.data?.id;
  }
  clog.info(
    `[webhook/pr-event] ${outcome} card screenId=${binding.screenId} messageId=${messageId ?? "?"} status=${ev.status} conv=${binding.conversationId}`,
  );

  // Record what the card now shows so a re-delivered webhook is a no-op.
  // Best-effort: if this write fails a re-delivery just re-renders the same card,
  // so log rather than swallow, to surface a persistent failure.
  const data = title === cardData.title ? undefined : { ...(binding.data as Record<string, unknown>), title };
  await setWidgetBindingStatus(binding.id, ev.status, messageId, data).catch((e) =>
    clog.warn(
      `[webhook/pr-event] setWidgetBindingStatus failed (binding=${binding.id} status=${ev.status}):`,
      e instanceof Error ? e.message : e,
    ),
  );
  return { outcome };
}

const prEventQueue = new Map<string, Promise<unknown>>();

/**
 * POST /automation — a Spaces automation's RUN_AGENT step (Spaces automations/services/claw-client.ts),
 * signed as Spaces. An automation fires on events nobody triggered, so the run is the agent's own
 * (lib/agent-owned-run.ts): its config, credentials and bot, no person's identity, keys or history.
 * Spaces gates the automation itself (an AUTOMATIONS admin who isn't the author approves each
 * version); here the agent must be added to the workspace: of the agents named `agentSlug`, the
 * one with an active principal there.
 *   { agentSlug, workspaceId, sessionId, task, context?, callbackUrl, conversationId?, channelId? }
 */
router.post("/automation", requireSpacesService, guard({ who: ["service:xyne-spaces"] }), async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const agentSlug = typeof body["agentSlug"] === "string" ? body["agentSlug"].trim() : "";
  const workspaceId = typeof body["workspaceId"] === "string" ? body["workspaceId"] : "";
  if (!agentSlug || !workspaceId) {
    res.status(400).json({ success: false, error: "agentSlug and workspaceId are required" });
    return;
  }
  const candidates = await prisma.agent.findMany({ where: { slug: agentSlug }, take: 50 });
  const inWorkspace = [];
  for (const candidate of candidates) {
    if (await findAgentInstall(candidate.id, workspaceId).catch(() => null)) inWorkspace.push(candidate);
  }
  const agent = inWorkspace[0];
  if (!agent) {
    res.status(403).json({ success: false, error: `agent "${agentSlug}" is not added to this workspace` });
    return;
  }
  if (inWorkspace.length > 1) {
    res.status(409).json({ success: false, error: `more than one agent "${agentSlug}" is added to this workspace` });
    return;
  }
  const { userId: _ignored, userName: _n, userEmail: _e, ...rest } = body;
  req.body = { ...rest, agentSlug: agent.slug, workspaceId, runAs: "agent" };
  await handleAutomationWebhook(req, res, agent.slug, agent.orgId);
});

// The Xyne Colleague's conversation with its agent in a call (lib/agent-conversation.ts).
router.post("/agent-conversation", requireSpacesService, guard({ who: ["service:xyne-spaces"] }), handleAgentConversationTurn);
router.post("/agent-conversation/cancel", requireSpacesService, guard({ who: ["service:xyne-spaces"] }), handleAgentConversationCancel);
router.post("/agent-conversation/:sessionId/progress", requireRuntime, requireResultToken((req) => req.params["sessionId"]), guard({ who: ["run"], params: { sessionId: session.own } }), handleAgentConversationProgress);

router.post("/pr-event", requireSpacesService, guard({ who: ["service:xyne-spaces"] }), async (req: Request, res: Response) => {
  // Ack immediately — never block the caller (the backend webhook handler).
  res.json({ success: true });

  const ev = coercePrEventInput(req.body);
  if (!ev) {
    clog.warn(`[webhook/pr-event] rejected payload: ${JSON.stringify(req.body)?.slice(0, 300)}`);
    return;
  }

  // Serialize per PR URL so two rapid events for the same PR can't race the
  // status write (and thus the dedup check).
  const key = normalizePrUrl(ev.prUrl);
  const prev = prEventQueue.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    try {
      const r = await syncWebhookPrCard(ev);
      clog.info(
        `[webhook/pr-event] provider=${ev.provider} status=${ev.status} url=${key} → ${r.outcome === "skipped" ? `skipped:${r.reason}` : r.outcome.toUpperCase()}`,
      );
    } catch (e) {
      clog.warn(`[webhook/pr-event] failed url=${key}:`, e instanceof Error ? e.message : e);
    }
  });
  prEventQueue.set(key, next);
  void next.finally(() => {
    if (prEventQueue.get(key) === next) prEventQueue.delete(key);
  });
});

// ── Unified tool-authored UI widgets ───────────────────────────────────────
//
// The claw runtime transports typed domain payloads only. This is the single
// choke point that resolves Spaces routing, signs interactive actions, builds
// Flow JSON, and chooses create vs update behavior. A future widget adds one
// shared union variant and one branch here; HTTP/SSE plumbing stays unchanged.
const UI_WIDGET_DELIVERY_TTL_SECONDS = 24 * 60 * 60;
const UI_WIDGET_CLAIM_TTL_SECONDS = 30;

function uiWidgetDeliveryKey(sessionId: string, widgetId: string): string {
  return `ui-widget-delivery:${sessionId}:${widgetId}`;
}

async function acquireCreateWidget(sessionId: string, widgetId: string): Promise<string | null> {
  const redis = redisService.getConnection();
  const key = uiWidgetDeliveryKey(sessionId, widgetId);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const token = crypto.randomUUID();
    const acquired = await redis.set(key, `posting:${token}`, "EX", UI_WIDGET_CLAIM_TTL_SECONDS, "NX");
    if (acquired === "OK") return token;
    const state = await redis.get(key);
    if (state === "delivered") return null;
    // A final-callback fallback can race the live event. Wait for the first
    // renderer to commit instead of posting a duplicate card.
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for widget delivery claim (${widgetId})`);
}

async function finishCreateWidget(sessionId: string, widgetId: string, token: string, delivered: boolean): Promise<void> {
  const redis = redisService.getConnection();
  const key = uiWidgetDeliveryKey(sessionId, widgetId);
  const current = await redis.get(key);
  if (current !== `posting:${token}`) return;
  if (delivered) {
    await redis.set(key, "delivered", "EX", UI_WIDGET_DELIVERY_TTL_SECONDS);
  } else {
    await redis.del(key);
  }
}

export interface WidgetFlowContext {
  agentSlug: string;
  channelId: string;
  conversationId: string;
  userId: string;
  spacesAppId?: string | null | undefined;
  /** Omitted on the Spaces path, keeping its signature payload byte-identical
   *  to cards minted before this existed. */
  surface?: "xyne-ai";
  /** Signed, so a tampered card can't redirect the continuation elsewhere. */
  chatMessageId?: string;
}

/**
 * UiWidget → signed FlowDefinition. Shared by both surfaces so the
 * `user-answer` signature payload, which flow-action.ts rebuilds byte-for-byte,
 * has one definition. Null for `plan` (its own path) and for empty payloads.
 */
export async function widgetToFlow(
  widget: UiWidget,
  ctx: WidgetFlowContext,
): Promise<FlowDefinition | null> {
  const withAppId = (flow: FlowDefinition): FlowDefinition =>
    withSpacesAppId(flow, ctx.spacesAppId);

  switch (widget.type) {
    case "question": {
      const { questionId, questions } = widget.payload;
      if (!questionId || questions.length === 0) return null;
      const { signAction } = await import("./mcp.js");
      const flow = withAppId(buildUserQuestionFlow(questions, {
        questionId,
        agentSlug: ctx.agentSlug,
        channelId: ctx.channelId,
        conversationId: ctx.conversationId,
        userId: ctx.userId,
      }));
      const surfaceFields = ctx.surface
        ? { surface: ctx.surface, chatMessageId: ctx.chatMessageId ?? "" }
        : {};
      flow.data = {
        ...(flow.data ?? {}),
        ...surfaceFields,
        signature: signAction({
          actionType: "user-answer",
          questionId,
          userId: ctx.userId,
          agentSlug: ctx.agentSlug,
          spacesAppId: ctx.spacesAppId ?? "",
          channelId: ctx.channelId,
          conversationId: ctx.conversationId,
          ...surfaceFields,
        }),
      };
      return flow;
    }
    case "code":
      if (!widget.payload.code.trim()) return null;
      return withAppId(buildCodeFlow(widget.payload.code, widget.payload.language));
    case "diff":
      if (!widget.payload.path.trim() || !widget.payload.patch.trim()) return null;
      return withAppId(buildDiffFlow(widget.payload.path.trim(), widget.payload.patch));
    case "chart":
      return withAppId(buildChartFlow(widget.payload));
    default:
      return null;
  }
}

/**
 * No-channel counterpart to renderUiWidget: persists the card onto its assistant
 * row and publishes it to the live bus. Must stay reachable from both claw
 * transports — SSE and the internal /progress handlers (the default).
 */
export async function deliverXyneAiWidget(args: {
  widget: UiWidget;
  agentSlug: string;
  conversationId: string;
  userId?: string | null | undefined;
  orgId?: string | null | undefined;
  assistantMessageId?: string | null | undefined;
}): Promise<FlowDefinition | null> {
  if (args.widget.type === "plan") return null;

  const target = await resolveXyneAiCardTarget({
    assistantMessageId: args.assistantMessageId,
    conversationId: args.conversationId,
    agentSlug: args.agentSlug,
  });
  const assistantMessageId = target?.chatMessageId ?? null;
  const userId = target?.userId ?? args.userId ?? null;
  const orgId = target?.orgId ?? args.orgId ?? null;
  const spacesAppId = target
    ? target.spacesAppId
    : orgId
      ? (await prisma.agent
          .findFirst({ where: { slug: args.agentSlug, orgId }, select: { spacesAppId: true } })
          .catch(() => null))?.spacesAppId ?? undefined
      : undefined;
  if (!orgId) {
    clog.warn(`[xyne-ai widget] no org scope for agent=${args.agentSlug} conv=${args.conversationId}; card will not be answerable`);
  }

  const flow = await widgetToFlow(args.widget, {
    agentSlug: args.agentSlug,
    channelId: "",
    conversationId: args.conversationId,
    userId: userId ?? "",
    spacesAppId,
    surface: "xyne-ai",
    chatMessageId: assistantMessageId ?? "",
  });
  if (!flow) return null;

  if (args.widget.type === "question" && (!assistantMessageId || !spacesAppId || !userId)) {
    clog.warn(
      `[xyne-ai widget] question card not answerable conv=${args.conversationId} ` +
        `(assistantRow=${assistantMessageId ? "yes" : "no"}, spacesAppId=${spacesAppId ? "yes" : "no"}, userId=${userId ? "yes" : "no"})`,
    );
  }

  // Persist BEFORE the caller emits: replaceUiFlow finds the card by screenId.
  if (target) return deliverXyneAiFlow(flow, target);
  if (CONFIG.liveToolCallsEnabled && userId) {
    publishLiveEvent(args.conversationId, {
      type: "ui-flow",
      conversationId: args.conversationId,
      agentSlug: args.agentSlug,
      userId,
      flow,
      ts: Date.now(),
    });
  }
  return flow;
}

/**
 * The result-payload cards of a messaging-channel run: connector and
 * provider suggestions as sign-in links, and the question set the run asked
 * (also published live, so the widget claim keeps it to one delivery).
 */
async function deliverChannelRunCards(args: {
  sessionId: string;
  ctx: SessionContext;
  target: NonNullable<SessionContext["channelDelivery"]>;
  userId: string;
  payload: {
    pendingConnectorSuggestions?: PendingConnectorSuggestions;
    pendingProviderSuggestions?: PendingProviderSuggestions;
    blockedConnectors?: string[];
    pendingAgentCard?: { variant: string; slug?: string; slugs?: string[] };
  };
}): Promise<void> {
  const { ctx, target, userId, payload } = args;
  const { deliverChannelAgentCards, deliverChannelConnectorCards, deliverChannelProviderCards } = await import("../surfaces/messaging/widgets.js");
  const agentCard = payload.pendingAgentCard;
  if (agentCard && ctx.agentOrgId && agentCard.variant !== "draft") {
    await deliverChannelAgentCards({
      target,
      userId,
      orgId: ctx.agentOrgId,
      currentAgentSlug: ctx.agentSlug,
      card:
        agentCard.variant === "profile-list"
          ? { variant: "profile-list", slugs: agentCard.slugs ?? [] }
          : agentCard.variant === "summary"
            ? { variant: "summary" }
            : { variant: "profile", ...(agentCard.slug ? { slug: agentCard.slug } : {}) },
    });
  }
  if (payload.pendingConnectorSuggestions) {
    await deliverChannelConnectorCards({
      target,
      userId,
      agentSlug: ctx.agentSlug,
      agentOrgId: ctx.agentOrgId ?? null,
      suggestions: payload.pendingConnectorSuggestions,
      blockedConnectors: payload.blockedConnectors,
    });
  }
  if (payload.pendingProviderSuggestions) {
    await deliverChannelProviderCards({ target, userId, suggestions: payload.pendingProviderSuggestions });
  }
  const pendingQuestions = (payload as { pendingQuestions?: Array<{ questionId: string; questions?: import("xyne-claw-shared").UserQuestion[] }> }).pendingQuestions;
  for (const q of pendingQuestions ?? []) {
    if (!q.questions?.length) continue;
    await renderUiWidget(args.sessionId, {
      id: `question:${q.questionId}`,
      type: "question",
      operation: "create",
      payload: { questionId: q.questionId, questions: q.questions },
    }, ctx.conversationId, ctx.agentSlug, ctx);
  }
}

async function renderUiWidget(
  sessionId: string,
  widget: UiWidget,
  conversationId?: string | null,
  agentSlug?: string | null,
  knownContext?: SessionContext,
): Promise<boolean> {
  if (widget.type === "plan") {
    await renderPlanCard(sessionId, widget.payload.todos, conversationId, agentSlug);
    return true;
  }

  const claim = await acquireCreateWidget(sessionId, widget.id);
  if (!claim) return false;
  let delivered = false;
  try {
    const ctx = knownContext ?? await resolveSessionContext(sessionId, conversationId ?? null, agentSlug ?? null);
    // Messaging channels have no Flow renderer: the card is translated into
    // the messenger's own buttons, lists and files instead. A question waits
    // for the result callback (knownContext set) so it lands under the reply
    // that introduces it rather than ahead of it.
    if (ctx?.channelDelivery) {
      if (widget.type === "question" && !knownContext) return false;
      const { deliverChannelWidget } = await import("../surfaces/messaging/widgets.js");
      delivered = await deliverChannelWidget({
        target: ctx.channelDelivery,
        userId: ctx.targetUserId ?? ctx.mentionedUserId ?? ctx.senderId ?? "",
        widget,
        agentSlug: ctx.agentSlug,
        conversationId: ctx.conversationId,
      });
      return delivered;
    }
    if (!ctx || !ctx.channelId || !ctx.bot) return false;
    // Static/live artifacts historically render only for conversation replies;
    // clarification questions also support approval-mode agent runs.
    if (widget.type !== "question" && ctx.responseMode !== "conversation") return false;
    const log = createLogger("webhook/ui-widget", ctx.traceId ?? sessionId.slice(0, 8));

    const flow = await widgetToFlow(widget, {
      agentSlug: ctx.agentSlug ?? "",
      channelId: ctx.channelId,
      conversationId: ctx.conversationId,
      userId: ctx.senderId,
      spacesAppId: ctx.spacesAppId,
    });
    if (!flow) return false;

    await spacesAppFetch("/chat/postMessage", {
      channelId: ctx.channelId,
      conversationId: ctx.conversationId,
      flow,
      userId: ctx.spacesAppUserId,
    }, ctx.bot);
    delivered = true;
    log.info(`Posted ${widget.type} UI widget ${widget.id} in thread ${ctx.conversationId}`);
    return true;
  } finally {
    await finishCreateWidget(sessionId, widget.id, claim, delivered).catch(() => {});
  }
}

// ── POST /webhook/progress — live tool-call update from xyne-claw ───────────
//
// xyne-claw POSTs here on every tool_execution_start (throttled to 10s).
// We look up the session, then call updateMessage on the progress placeholder.

router.post("/progress", requireRuntime, requireResultToken((req) => req.body?.sessionId), guard({ who: ["run"], body: { sessionId: session.own } }), revealProgressBody, async (req: Request, res: Response) => {
  // Acknowledge immediately — we never block xyne-claw
  res.json({ success: true });
  await handleRunProgress({ ...req.body, sessionId: resultRun(res).sid });
});

/**
 * A run's progress update (tool label, sandbox preview, PR card, …), as /progress takes it.
 * Also called in-process by run-stream.ts for the same events, never by a request back to
 * claw-auth: the mesh doesn't let claw-auth call itself.
 */
export async function handleRunProgress(body: Record<string, unknown>): Promise<void> {  const { sessionId, toolLabel, toolInvocation } = body as {
    sessionId?: string;
    toolLabel?: string;
    toolInvocation?: unknown;
  };
  // The run's own conversation and agent (its session, a refired run's recovery context, else
  // its row), never ones the body names: a run's progress can't attach it to another
  // conversation. For progress that needs ctx (label updates).
  const own = sessionId
    ? (await getSession(sessionId).catch(() => null))
      ?? (await getRecoveryContextForSession(sessionId).catch(() => null))
      ?? (await agentRunRepository.findBySessionId(sessionId).catch(() => null))
    : null;
  const conversationId = own?.conversationId ?? null;
  const agentSlug = own?.agentSlug ?? null;


  // Keep the mid-run message-queue slot alive: a progress callback proves this
  // conversation's run is still active, so refresh the busy TTL. This is what
  // prevents a long run from TTL-expiring its slot and letting a second message
  // acquire concurrently (and a late finalizer from releasing the wrong slot).
  if (conversationId && agentSlug) {
    // A twin's busy marker is PER-USER, so a plain refreshSlot(conv, agent) would
    // PEXPIRE the wrong (unscoped) key and let the real per-user marker TTL-expire
    // → a queued same-owner tag could then SET NX its way in as a second
    // concurrent run (the exact slot-theft this closes). Resolve the owner from
    // the session; if that lookup fails, SKIP the refresh entirely rather than
    // touch the unscoped key (a missed refresh only shortens the TTL — safe; a
    // wrong-key refresh reintroduces the concurrency bug).
    if (agentSlug === "digital-twin") {
      const ctx = sessionId ? await getSession(sessionId).catch(() => null) : null;
      if (ctx?.mentionedUserId) {
        await refreshSlot(conversationId, agentSlug, undefined, ctx.mentionedUserId).catch(() => {});
        if (sessionId) await attachSlotSession(conversationId, agentSlug, sessionId, ctx.mentionedUserId).catch(() => {});
      }
    } else {
      await refreshSlot(conversationId, agentSlug).catch(() => {});
      if (sessionId) await attachSlotSession(conversationId, agentSlug, sessionId).catch(() => {});
    }
  }

  if (!sessionId) return;

  // An answer nobody tagged the agent for stays a draft until the Spaces backend posts
  // it, if at all. Its tool calls are kept for the trace; nothing else it does on the way
  // (cards, plan, live preview, progress) shows in the thread.
  if (isProactivityRun((await getSession(sessionId).catch(() => null))?.triggerSource)) {
    await touchRunRecovery(sessionId).catch(() => {});
    if (toolInvocation) {
      agentRunRepository.appendToolInvocation(sessionId, toolInvocation).catch((e) => {
        clog.warn(`[webhook/progress] appendToolInvocation failed for ${sessionId}:`, e instanceof Error ? e.message : e);
      });
    }
    return;
  }

  let widget: UiWidget | null = isUiWidget(body["widget"]) ? body["widget"] : null;

  // Rolling-deploy compatibility: accept the widget-specific progress shapes
  // emitted by older claw pods and normalize them into the unified contract.
  // New widget types never add another transport branch here.
  if (!widget && body["kind"] === "plan" && Array.isArray(body["todos"])) {
    widget = { id: "plan", type: "plan", operation: "upsert", payload: { todos: body["todos"] as Todo[] } };
  } else if (!widget && body["kind"] === "code" && typeof body["code"] === "string") {
    widget = {
      id: `legacy-code:${crypto.randomUUID()}`,
      type: "code",
      operation: "create",
      payload: { code: body["code"], ...(typeof body["language"] === "string" ? { language: body["language"] } : {}) },
    };
  } else if (!widget && body["kind"] === "diff" && typeof body["path"] === "string" && typeof body["patch"] === "string") {
    widget = {
      id: `legacy-diff:${crypto.randomUUID()}`,
      type: "diff",
      operation: "create",
      payload: { path: body["path"], patch: body["patch"] },
    };
  } else if (!widget && body["kind"] === "chart") {
    const caption = typeof body["caption"] === "string" && body["caption"].trim() ? body["caption"].trim() : undefined;
    if ((body["type"] === "line" || body["type"] === "area") && Array.isArray(body["series"])) {
      const series = body["series"].map((row) => row as { x: string; y: number; series?: string });
      widget = {
        id: `legacy-chart:${crypto.randomUUID()}`,
        type: "chart",
        operation: "create",
        payload: { type: body["type"], series, ...(caption ? { caption } : {}) },
      };
    } else if ((body["type"] === "bar" || body["type"] === "pie" || body["type"] === "donut") && Array.isArray(body["points"])) {
      const points = body["points"].map((point) => point as { label: string; value: number });
      widget = {
        id: `legacy-chart:${crypto.randomUUID()}`,
        type: "chart",
        operation: "create",
        payload: { type: body["type"], points, ...(caption ? { caption } : {}) },
      };
    }
  }

  if (widget && !isUiWidget(widget)) widget = null;
  if (widget) {
    void touchRunRecovery(sessionId).catch(() => {});
    void renderUiWidget(sessionId, widget, conversationId, agentSlug).catch((err) =>
      clog.warn(`[webhook/progress] ${widget?.type ?? "unknown"} widget failed for ${sessionId}:`, err instanceof Error ? err.message : err),
    );
    return;
  }

  // PR card: a create/merge pull-request subagent tool fires kind:"pr" with a
  // canonical, provider-neutral PR fact. Post (first time) or update-in-place the
  // PR card in the thread. Serialized per session; best-effort — never blocks.
  if ((body as { kind?: string }).kind === "pr") {
    void touchRunRecovery(sessionId).catch(() => {});
    const rawPr = (body as { pr?: unknown }).pr;
    const pr = coercePrInput(rawPr);
    if (pr) {
      clog.info(
        `[webhook/progress] kind:pr received sessionId=${sessionId} provider=${pr.provider} status=${pr.status} number=${pr.number ?? "?"} repo=${pr.repo ?? "?"}`,
      );
      renderPrCard(sessionId, pr, conversationId, agentSlug).catch((e) =>
        clog.warn(`[webhook/progress] renderPrCard failed for ${sessionId}:`, e instanceof Error ? e.message : e),
      );
    } else {
      clog.warn(
        `[webhook/progress] kind:pr REJECTED by coercePrInput sessionId=${sessionId} raw=${JSON.stringify(rawPr)?.slice(0, 300)}`,
      );
    }
    return;
  }

  if (body["kind"] === "interim" && typeof body["text"] === "string") {
    const interimText = body["text"];
    const ctx = await resolveSessionContext(sessionId, conversationId, agentSlug).catch(() => null);
    if (ctx?.channelDelivery) {
      await sendInterimMessage(sessionId, ctx.channelDelivery, interimText).catch((err) => {
        clog.warn(`[webhook/progress] interim message failed for ${sessionId}: ${errMsg(err)}`);
      });
    }
    return;
  }

  await touchRunRecovery(sessionId).catch((err) => {
    clog.warn(`[webhook/progress] touchRunRecovery failed for ${sessionId}:`, err instanceof Error ? err.message : err);
  });

  // Incremental tool streaming — fires on every tool_execution_end
  if (toolInvocation) {
    agentRunRepository.appendToolInvocation(sessionId, toolInvocation).catch((e) => {
      clog.warn(`[webhook/progress] appendToolInvocation failed for ${sessionId}:`, e instanceof Error ? e.message : e);
    });
    // Live tap: fan this tool call out to v3 viewers (the durable copy is the
    // appendToolInvocation above). Resolve ctx — getSession is a Redis read —
    // only when the feature is on. Best-effort; never blocks the ack.
    if (CONFIG.liveToolCallsEnabled) {
      resolveSessionContext(sessionId, conversationId, agentSlug)
        .then((ctx) => {
          if (ctx && ctx.responseMode === "conversation" && ctx.conversationId) {
            publishLiveEvent(ctx.conversationId, {
              type: "invocation",
              conversationId: ctx.conversationId,
              agentSlug: ctx.agentSlug,
              userId: ctx.senderId,
              toolInvocation,
              ...(ctx.triggerSource ? { triggerSource: ctx.triggerSource } : {}),
              ts: Date.now(),
            });
          }
        })
        .catch(() => {});
    }
    return;
  }

  if (!toolLabel) return;

  // Record progress for the Agent Control Center (fire-and-forget)
  agentRunRepository.updateProgress(sessionId, toolLabel).catch(() => {});

  const ctx = await resolveSessionContext(sessionId, conversationId, agentSlug).catch(() => null);
  if (!ctx) return;
  // Only publish progress for conversation mode (DM / app-mention) — approval mode has no live surface.
  if (ctx.responseMode !== "conversation") return;

  // Live tap: fan the progress label out to v3 viewers (drives the spinner chip).
  if (CONFIG.liveToolCallsEnabled && ctx.conversationId) {
    publishLiveEvent(ctx.conversationId, {
      type: "label",
      conversationId: ctx.conversationId,
      agentSlug: ctx.agentSlug,
      userId: ctx.senderId,
      toolLabel,
      ts: Date.now(),
    });
  }

  const log = createLogger("webhook/progress", ctx.traceId ?? sessionId.slice(0, 8));

  if (ctx.channelDelivery) return;

  // Spaces-side progress needs a real Spaces surface. Two cases produce
  // thousands of guaranteed-4xx calls a day (prod 2026-08-11):
  //  - digital-twin: the shared twin app user isn't a participant of most
  //    channels its runs fire in → 403 "does not have access" per tool step.
  //    Twin activity has its own draft/DM surface; it never needs the spinner.
  //  - claw-only conversations (agent-chat/v3): ctx.conversationId is a
  //    claw-auth UUID with no Spaces row → 404 "Conversation not found".
  //    Spaces-origin runs always carry the channelId from the webhook payload,
  //    so a missing channelId marks a conversation Spaces can't resolve.
  // The v3 live tap above already delivered the label to claw's own UI.
  const spacesProgressDeliverable = ctx.agentSlug !== "digital-twin" && Boolean(ctx.channelId);
  if (!spacesProgressDeliverable) return;

  try {
    if (USE_EPHEMERAL_PROGRESS) {
      await emitAgentProgressWorking({
        sessionId,
        conversationId: ctx.conversationId,
        channelId: ctx.channelId,
        agentSlug: ctx.agentSlug,
        agentName: ctx.agentName,
        spacesAppUserId: ctx.spacesAppUserId,
        bot: ctx.bot,
      }, toolLabel);
      log.info(`Progress (ephemeral): ${toolLabel} → conv=${ctx.conversationId}`);
    } else if (ctx.progressMessageId) {
      await spacesAppFetch("/chat/updateMessage", {
        messageId: ctx.progressMessageId,
        markdownText: `${toolLabel}`,
        userId: ctx.spacesAppUserId,
      }, ctx.bot);
      log.info(`Progress (placeholder): ${toolLabel} → messageId=${ctx.progressMessageId}`);
    }
    // else: placeholder mode with no placeholderId (initial post failed) — silently skip
  } catch (err) {
    log.warn("Failed to publish agent progress signal", { error: errMsg(err) });
  }
}

/**
 * How long a message waits for Redis: Spaces sends it once and stops listening after 15 seconds,
 * but its run still starts. Well inside the five minutes the sender's approval lasts.
 */
const EVENT_CLAIM_WAIT_MS = 2 * 60_000;

// ── Claw agents (Spaces apps with an AGENT bot) ─────────────────────────────
// Spaces delivers mentions / DMs for an agent's bot user here, with an event
// token (x-spaces-event) it signed: names the sender (sub), the agent's app
// (app), and binds the exact body (bh). No app secret, and the user comes from
// the token, never from the body alone.
async function verifyAppEvent(req: Request, res: Response, next: () => void): Promise<void> {
  const appId = req.params["appId"];
  if (typeof appId !== "string" || !appId) {
    res.status(400).json({ success: false, error: "appId is required" });
    return;
  }
  const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
  const ev = await verifySpacesEvent(req.headers[EVENT_HEADER], appId, rawBody);
  if (typeof ev === "string") {
    clog.warn(`[webhook/app] event token rejected (${ev}) app=${appId}`);
    res.status(401).json({ success: false, error: "invalid event token" });
    return;
  }
  // Flow-card clicks have their own route (flow-action.ts); their tokens are not events here.
  if (ev.purpose === FLOW_ACTION_PURPOSE) {
    clog.warn(`[webhook/app] flow-action token sent to the event route app=${appId}`);
    res.status(401).json({ success: false, error: "invalid event token" });
    return;
  }
  const claim = await claimEventJti(ev.jti, EVENT_CLAIM_WAIT_MS);
  if (claim === "unavailable") {
    res.status(503).json({ success: false, error: "Service authentication unavailable" });
    return;
  }
  if (claim === "replay") {
    clog.warn(`[webhook/app] event replayed app=${appId} jti=${ev.jti}`);
    res.status(401).json({ success: false, error: "event replayed" });
    return;
  }

  const agentRow = await prisma.agent.findUnique({ where: { spacesAppId: appId } });
  if (!agentRow || !(await findAgentInstall(agentRow.id, ev.workspaceId).catch(() => null))) {
    clog.warn(`[webhook/app] no claw agent active for app=${appId} workspace=${ev.workspaceId}`);
    res.status(404).json({ success: false, error: "Agent not found" });
    return;
  }

  // The body is bound to the token by its hash; its user and workspace must also be the token's.
  const payload = ((req.body ?? {}) as { payload?: { userId?: unknown; workspaceId?: unknown } }).payload ?? {};
  if ((payload.userId !== undefined && payload.userId !== ev.spacesUserId) ||
      (payload.workspaceId !== undefined && payload.workspaceId !== ev.workspaceId)) {
    clog.warn(`[webhook/app] body identity does not match the event token app=${appId}`);
    res.status(401).json({ success: false, error: "identity mismatch" });
    return;
  }
  // A person's mention carries their Claw user token: off the payload before anything logs,
  // stores or prompts it, kept only for the run's Spaces calls.
  const clawUserToken = takeEventClawUserToken(req.body, ev.spacesUserId);

  res.locals["clawAgentRow"] = agentRow;
  res.locals["spacesEvent"] = ev;
  res.locals["clawUserToken"] = clawUserToken;
  // The rest of the event acts as its sender, the person the token names. A sender with no
  // Claw account yet only gets the setup notice (handleWebhook), which reads no one's rows.
  const sender = await appEventSender(ev, agentRow);
  if (!sender) return handleWebhook(req, res, clawUserToken);
  enterAs(req, sender, next);
}

// The event's conversation is the one Spaces delivered it in (the token binds the body); its sender
// writes to it like any other writer (webhook-acl.ts senderWritesConversation).
router.post("/app/:appId", verifyAppEvent, guard({ who: ["user"] }), senderWritesConversation, async (req: Request, res: Response): Promise<void> =>
  handleWebhook(req, res, res.locals["clawUserToken"] as string | undefined));

export { router as webhookRouter };
