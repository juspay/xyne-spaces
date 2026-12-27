import { beginJudgeRun } from "./judge-trace.js";
import { pinRunOptimizations, tierOptimizationDefaults } from "./optimizations.js";
import {
  type ActiveRunControl,
  buildInterruptSummary,
  ensureActiveRun,
  finishActiveRun,
  normalizeExperimentContext,
  processTask,
  sendCallback,
} from "./routes/run.js";
import { resolveTaskCommandMode } from "./task-commands.js";
import type {
  CallableAgentLightSpec,
  CallableAgentSpec,
} from "./agent-delegation.js";
import { RunNotStartedError } from "./data-plane.js";
import { createLogger } from "./logger.js";
import { withUsageScope } from "./llm-usage.js";
import { pinRunSessionToken } from "./run-credentials.js";
import { holdRunScopeToken } from "./run-encryption-scope.js";
import { isSafeId, isSafeObjectKey, isSessionOf } from "./safe-id.js";
import { finishedResult, type MarkerRun } from "./result-marker.js";
import { runMemoryBankId } from "./memory-search.js";
import { isAllowedCwd } from "./workspace.js";

const clog = createLogger("run-execution");

export interface InternalRunPayload {
  userId?: string;
  /** The org the run acts in: names the agent's memory bank (bankIdForAgentOrg). */
  orgId?: string;
  userName?: string;
  userEmail?: string;
  task?: string;
  context?: string;
  conversationId?: string;
  /** When set, this OVERRIDES conversationId for the persistent-session
   *  lookup (the PI session JSONL filename). Used by chat branching: the
   *  conversation row stays the same so the UI keeps one thread, but the
   *  underlying PI session lives at a branched id like
   *  `${conversationId}__branch__${assistantMessageId}` so context from the
   *  selected branch doesn't leak across siblings. */
  piSessionConversationId?: string;
  // Optional upstream-provided Spaces thread/conversation ID. Surfaced to
  // the agent's system metadata so it can construct thread-link citations
  // even when the agent session's own conversationId is a synthetic one
  // (e.g. scheduled job IDs). Caller-side wiring: webhook.ts / agent-chat.ts
  // forward this field when they have a Spaces conversation context.
  spacesConversationId?: string;
  callbackUrl?: string;
  systemPrompt?: string;
  agentConfig?: Record<string, unknown>;
  agentSlug?: string;
  channelId?: string;
  cwd?: string;
  eventType?: string;
  scheduledJobId?: string;
  traceId?: string;
  skills?: {
    slug?: string;
    name: string;
    description?: string;
    content: string;
    // Bundled skill files (scripts/, assets, …) materialized alongside
    // SKILL.md by writeSessionSkills. Omitting this here silently dropped a
    // skill's script folder on the top-level run path.
    files?: { relativePath: string; content: string; contentType?: string | null }[];
  }[];
  provider?: string;
  // Ordered fallback chain set by the agent owner via the Provider tab.
  // First entry is the primary parent; subsequent entries are walked on
  // quota exhaustion before dropping to "spaces" (LiteLLM/Kimi).
  providerOrder?: string[];
  subagentProviders?: Record<string, string>;
  subagentProviderMode?: "parent" | "spaces" | "fast-model";
  providerConfigs?: Record<
    string,
    {
      apiKey: string;
      model: string;
      baseUrl?: string;
      authType?: string;
      reasoningEffort?: string;
    }
  >;
  progressUrl?: string;
  attachments?: Array<{ fileName: string; mimeType: string; data: string }>;
  recordingRefs?: Array<{ attachmentId: string; fileName: string; mimeType: string; fileSize: number }>;
  /** What the user attached, as saved-result names at the data plane (claw-auth saved them). */
  savedFiles?: string[];
  additionalInstructions?: string;
  researchContext?: {
    type: string;
    id?: string;
    name: string;
    repositoryId?: string;
    productId?: string;
  };
  customSubagents?: import("./subagent-tools.js").CustomSubagentSpec[];
  callableAgents?: Array<CallableAgentSpec | CallableAgentLightSpec>;
  delegationMode?: "orchestrator";
  // claw-auth-issued per-run identifiers. sessionId is the URL-bound run id;
  // sessionToken is an HMAC bearer used on every outbound /sessions/:sessionId/mcp/*
  // call back to claw-auth. Both REQUIRED in production — required check below.
  sessionId?: string;
  sessionToken?: string;
  /** claw-auth-signed scope for xyne-claw-encryption (run-encryption-scope.ts); absent when it isn't deployed. */
  encryptionScopeToken?: string;
  /** The run at the data plane (data-plane.ts). `task` and `context` above are its markers. */
  dataPlane?: { runId: string; task?: import("./data-plane.js").TaskMeta; platformCredentialRef?: string };
  ticketIds?: string[];
  canvasIds?: string[];
  callIds?: string[];
  // Stable per-unit-of-work key for run idempotency. Set by the recovery
  // worker to the rootSessionId so a re-dispatch of an already-completed run
  // is detected (via the GCS result marker) and NOT re-executed. Absent on
  // first dispatch (the marker is then keyed by sessionId).
  idempotencyKey?: string;
  // `/compact`: force a one-shot compaction of the resumed session before the
  // first turn runs (only fires when resuming an existing session). Plumbed
  // into the initial runAttempt below.
  compactBeforeRun?: boolean;
  /** Branching: when true, runTask branches the PI session at the last user
   *  entry so the new assistant turn becomes a sibling of the previous one. */
  isRegenerate?: boolean;
  detached?: boolean;
  fastMode?: boolean;
  resumedFromHandoff?: boolean;
  /** Names of the background tasks stopped at the last handover (run-queue-worker.ts). */
  stoppedTasks?: string[];
  optimizations?: unknown;
  memoryBankId?: string;
  /** Digital Twin mention flow: who @mentioned the user, and the channel name.
   *  Fed into the twin_deliver mandate's who/where line in the SYSTEM prompt so
   *  the model knows who's asking and where — the thread history only carries a
   *  raw sender id. Set by claw-auth webhook.ts on USER_MENTIONED dispatches. */
  senderName?: string;
  channelName?: string;
  /** Pipeline mode gate. 'plan' (agent.config.planMode) ⇒ read-only palette +
   *  terminal propose-plan tool; the agent proposes a plan and STOPS.
   *  'daily_brief' (agent.config.dailyBriefMode) ⇒ read-only palette + subagents
   *  + terminal emit_brief tool; the agent gathers, emits the structured brief,
   *  and STOPS. 'auto' (or absent) ⇒ today's behavior, unchanged. Set by
   *  claw-auth, trust-gated on the matching agent config flag. */
  mode?: "plan" | "auto" | "daily_brief";
  /** /experiment autonomous exploration mode context, forwarded by claw-auth. */
  experiment?: {
    id?: string;
    epoch?: number;
    deadlineAt?: string;
    focus?: string;
    /** "understanding" = coverage-gated variant: exit on an exhausted
     *  code-path frontier instead of the deadline. Set by claw-auth. */
    kind?: "understanding" | "framework" | "security" | "repo-history";
  };
  /** True when this run is Turn 2 (auto) dispatched right after a plan was
   *  approved (or a trivial plan auto-continued). Used only to emit a
   *  mode_switch debug event; behavior is identical to any other auto run. */
  planContinuation?: boolean;
  generateFollowUpSuggestions?: boolean;
  /** Multi-agent direct chat: the turns other agents answered that this
   *  agent's own session has not seen, as a text note in two variants. The
   *  runtime sends `resume` when it resumes the agent's session and `fresh`
   *  when it starts one (a first appearance, a new branch, a lost archive).
   *  Absent for every chat that never switched agents. */
  agentHandoff?: AgentHandoffNote;
}

export interface AgentHandoffNote {
  resume?: string | null;
  fresh?: string | null;
}

/** `held`: none of it ran here and it is to be tried again later: another pod's lease on it hasn't lapsed yet, or this pod is draining. */
export type RunOutcome = "completed" | "failed" | "cancelled" | "rescheduled" | "held";

export interface RunExecutionHooks {
  /** `begun`: the task had reached the session, so the next pod resumes it. `stoppedTasks`: its background tasks that were stopped. */
  onDrainRequested?: (begun: boolean, stoppedTasks: string[]) => Promise<"reschedule" | "continue">;
  /** Run-queue ownership fencing: true once this pod has lost the run-owner
   *  key to a stalled-job takeover. Output channels enforce it via the fenced
   *  session set in run-ownership.ts. */
  isFencedOut?: () => boolean;
}

export interface RunExecutionState {
  hooks?: RunExecutionHooks;
  /** InternalRunPayload.stoppedTasks. */
  stoppedTasks?: string[] | undefined;
  outcome?: RunOutcome;
}

/** What to answer for a run that never started here; undefined when another pod answers for it. */
async function answerForNotStarted(err: RunNotStartedError, active: ActiveRunControl, markerKey: string, run: MarkerRun): Promise<Record<string, unknown> | undefined> {
  if (active.userCancelled) return { status: "cancelled" };
  // Refused: another pod has the run, or it ended. Given up or draining: it is started again elsewhere.
  if (err.refused || active.abandoned || active.drainCancelled) return undefined;
  // An earlier delivery of the same job may have finished it.
  if (await finishedResult(markerKey, run).catch(() => null)) return undefined;
  // A new message is waiting for this turn to end (applyGracefulInterrupt).
  if (active.gracefulInterruptRequested) return { status: "completed", result: buildInterruptSummary("") };
  return { status: "failed", error: "The run could not be started. Please try again." };
}

export async function executeRunFromPayload(
  payload: InternalRunPayload,
  hooks?: RunExecutionHooks,
): Promise<RunOutcome> {
  const {
    userId,
    userName,
    userEmail,
    task,
    context,
    conversationId,
    piSessionConversationId,
    spacesConversationId,
    callbackUrl,
    systemPrompt,
    agentConfig,
    agentSlug,
    channelId,
    cwd: requestCwd,
    eventType,
    scheduledJobId,
    traceId,
    skills,
    provider,
    providerOrder,
    subagentProviders,
    subagentProviderMode,
    providerConfigs,
    progressUrl,
    attachments,
    recordingRefs,
    savedFiles,
    additionalInstructions,
    researchContext,
    customSubagents,
    callableAgents,
    delegationMode,
    sessionId: providedSessionId,
    sessionToken,
    ticketIds,
    canvasIds,
    callIds,
    idempotencyKey,
    compactBeforeRun,
    isRegenerate,
    fastMode,
    resumedFromHandoff,
    optimizations,
    memoryBankId: payloadMemoryBankId,
    orgId,
    senderName,
    channelName,
    mode,
    experiment: rawExperiment,
    planContinuation,
    generateFollowUpSuggestions: shouldGenerateFollowUpSuggestions,
    agentHandoff,
  } = payload;

  const sessionId = (providedSessionId ?? "").trim();
  const trimmedSessionToken = (sessionToken ?? "").trim();
  if (!sessionId || !trimmedSessionToken) {
    clog.error(`[run-execution] refusing run without sessionId/sessionToken (sessionId=${sessionId || "(empty)"})`);
    return "failed";
  }
  // The same ids /run checks (routes/run.ts): they end up in file paths (workspace, session
  // and skill dirs), and a queued run doesn't pass through /run. A queued run's idempotency key may
  // also be a surface's own message id ("slash:<team>:<channel>:<ts>"), so it has a wider form here.
  const unsafe = ([[isSafeId, sessionId, conversationId, agentSlug], [isSafeObjectKey, idempotencyKey]] as const).some(
    ([isSafe, ...ids]) => ids.some((id) => id !== undefined && id !== null && !(typeof id === "string" && isSafe(id))),
  );
  if (unsafe || (piSessionConversationId !== undefined && !isSessionOf(conversationId, piSessionConversationId))) {
    clog.error(`[run-execution] refusing run: one of its ids has an unsafe format`);
    return "failed";
  }
  if (requestCwd !== undefined && !(typeof requestCwd === "string" && isAllowedCwd(requestCwd))) {
    clog.error(`[run-execution] refusing run: its cwd is not under an allowed root`);
    return "failed";
  }
  // Queued runs reach here without /run; hold the encryption scope for them too.
  if (payload.encryptionScopeToken !== undefined && !holdRunScopeToken(sessionId, (userId ?? "").trim(), String(payload.encryptionScopeToken))) {
    clog.error(`[run-execution] refusing run: encryptionScopeToken does not match its session/user (sessionId=${sessionId})`);
    return "failed";
  }
  // The agent's bank in the run's org, as /run derives it (memory-search.ts).
  const memoryBankId = runMemoryBankId(agentSlug, orgId, payloadMemoryBankId);
  const effectiveMode = resolveTaskCommandMode(payload.dataPlane?.task?.command, mode);
  const experiment = normalizeExperimentContext(rawExperiment);
  const activeRun = ensureActiveRun(sessionId, payload);
  activeRun.canHandOver = !!hooks?.onDrainRequested;
  const state: RunExecutionState = { ...(hooks ? { hooks } : {}), stoppedTasks: payload.stoppedTasks };

  beginJudgeRun();
  pinRunOptimizations(optimizations, agentConfig?.["optimizations"], tierOptimizationDefaults(delegationMode));
  // Calls to claw-auth inside this run carry its session token (run-credentials.ts).
  pinRunSessionToken(trimmedSessionToken);

  try {
    // Early side calls (attachments, prefetch) run before runTask sets this.
    const usage = { runId: sessionId, userId, agentSlug, conversationId, ticketId: ticketIds?.[0] };
    await withUsageScope(usage, () => processTask(
      sessionId,
      trimmedSessionToken,
      (userId ?? "").trim(),
      (task ?? "").trim(),
      context,
      userName,
      userEmail,
      conversationId,
      piSessionConversationId,
      spacesConversationId,
      callbackUrl,
      systemPrompt,
      agentConfig,
      agentSlug,
      channelId,
      requestCwd,
      eventType,
      scheduledJobId,
      traceId,
      skills,
      provider,
      providerOrder,
      subagentProviders,
      subagentProviderMode,
      providerConfigs,
      progressUrl,
      attachments,
      recordingRefs,
      savedFiles,
      additionalInstructions,
      researchContext,
      customSubagents,
      callableAgents,
      delegationMode,
      ticketIds,
      canvasIds,
      callIds,
      idempotencyKey,
      isRegenerate,
      activeRun.abortController.signal,
      () => activeRun.abortController.abort(),
      compactBeforeRun,
      fastMode,
      resumedFromHandoff,
      memoryBankId,
      senderName,
      channelName,
      effectiveMode,
      experiment,
      planContinuation,
      shouldGenerateFollowUpSuggestions,
      typeof callbackUrl === "string" ? callbackUrl : undefined,
      agentHandoff,
      state,
    ));
  } catch (err) {
    clog.error(
      `[run-execution] run threw (sessionId=${sessionId}): ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
    );
    if (err instanceof RunNotStartedError) {
      const draining = activeRun.handoffRequested === true && !err.refused;
      if (hooks?.onDrainRequested && (err.held || draining) && !activeRun.userCancelled && !activeRun.abandoned) return "held";
      const answer = await answerForNotStarted(err, activeRun, idempotencyKey ?? sessionId, { userId, conversationId, agentSlug });
      if (answer && callbackUrl) {
        await sendCallback(callbackUrl, trimmedSessionToken, {
          sessionId,
          userId: userId ?? null,
          conversationId: conversationId ?? null,
          agentSlug: agentSlug ?? null,
          ...answer,
        });
      }
      if (activeRun.userCancelled) return "cancelled";
    }
    return "failed";
  } finally {
    finishActiveRun(sessionId, activeRun);
  }

  // Stopped while it was being handed over: nobody goes on with it.
  if (state.outcome === "rescheduled" && activeRun.userCancelled) {
    if (callbackUrl) {
      await sendCallback(callbackUrl, trimmedSessionToken, {
        sessionId,
        userId: userId ?? null,
        conversationId: conversationId ?? null,
        agentSlug: agentSlug ?? null,
        status: "cancelled",
      });
    }
    return "cancelled";
  }
  if (state.outcome) return state.outcome;
  if (activeRun.userCancelled === true || activeRun.abortController.signal.aborted) return "cancelled";
  return "completed";
}
