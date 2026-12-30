import { errorForLog } from "xyne-claw-shared/log-fields";
import { sanitizeAgentHandoff } from "./multi-agent-chat.js";
import { AGENT_RUN_USER, isAgentRunUser } from "./agent-owned-run.js";
import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { errMsg } from "./errors.js";
import { resolveProjectInstructions } from "./project-context.js";
import { loadHubRunContext, resolveSdlcHubContextForUser } from "./sdlc-repository-context.js";
import {
  chatMessageRepository,
  agentRunRepository,
  userProviderCredentialsRepository,
  userAgentInstructionRepository,
} from "../repositories/index.js";
import type { StartRunInput as RunRowInput } from "../repositories/agentRunRepository.js";
import { resolveBriefAgentSlug } from "../services/dailyBrief.js";
import { buildAgentCatalog } from "../services/agentCatalogService.js";
import {
  normalizeAttachedContext,
  buildAttachedContextPayload,
  type AttachedContextRef,
} from "../services/agentChatContextService.js";
import { parseSdlcAgentRunContext } from "../mcp/sdlc-agent-run-context.js";
import type { SpacesAuthContext } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { resolveCustomSubagentsForRun } from "./subagent-resolver.js";
import {
  resolveCallableAgentsForRun,
  resolveOrchestratorCallableAgentsForRun,
} from "./callable-agent-resolver.js";
import {
  mergeSdlcToolProfile,
  parseToolsConfig,
  resolveAgentToolsConfig,
  stripPlatformConfigKeys,
  isAgentInvocableBy,
  SDLC_AGENT_SLUG,
  runToolLimitOf,
  limitToolsConfig,
  runToolLimitAllows,
  type RunToolLimit,
} from "xyne-claw-shared";
import { markRunToolLimit, recordRunToolLimit } from "./run-tool-limit-note.js";
import { markSdlcRun, SDLC_AGENT_TOOL_PROFILE } from "./sdlc-run-tools.js";
import { getSessionByConv } from "./session-context.js";
import { mintSessionToken } from "./session-tokens.js";
import { failChatRun } from "./chat-run-record.js";
import { runEncryptionScopeToken, runScopeOwner } from "./encryption-scope-token.js";
import type { BrowserRun, RunSigned } from "./transit.js";
import { runFiles } from "./run-files.js";
import { approvedRunIn, cancelDataPlaneRun, handOutProviderConfigs, prepareDataPlaneRun, progressTargetOf, runCredentials, sealedTaskRefusal, SpacesHistoryRequest, type ApprovedRun, type AttachedRef, type DataPlaneRun, type GoalTurn, type RunApproval, type RunTokenScope } from "./data-plane.js";
import { resolveCanonicalUserIdOrSelf, resolveClawUserIdForSpacesIdentity, spacesUserIdForClawUser } from "./users-jit.js";
import {
  resolveAgentProviderConfigs,
  resolveSubagentProviderMode,
  type ProviderConfig,
} from "./agent-provider-config.js";
import { resolveFastMode } from "./fast-mode.js";
import { withoutMissingPin } from "./sandbox-repo-configs.js";
import { redisService } from "../redis.js";
import { getDmChannelForUserAndAgent, getWorkspaceIdForUser } from "./spaces-db.js";
import {
  isAllowedExternalCallbackUrl,
  isInternalCallbackOrigin,
  type ExternalResultCallbackConfig,
} from "../surfaces/external-api/delivery.js";
import { encryptSurfaceSecret } from "./surface-resolver.js";
import { isAgentAdmin } from "../middleware/agent-acl.js";
import { isScheduledOrAutomationEvent } from "./run-bridge.js";
import { dispatchRun } from "./dispatch-run.js";
import { toolUsageRankFor, wantsToolUsageRank } from "./tool-usage-rank.js";
import { runMemoryFields } from "./run-memory.js";
import { createLogger } from "../logger.js";
import type { SessionContext } from "../routes/webhook.js";
import { OWN_RUN_NOTE_REFUSED, RUN_APPROVAL_REQUIRED } from "./approval-retry.js";
import { getAgentBotAuth, type BotRef } from "./spaces-bot.js";
import { signNote } from "./session-note.js";

const log = createLogger("run");

/** A scheduled job's fire refused: its approval ended (or there is none). Its owner approves it
 *  again from the job ("Approve to run"); retrying the fire can't help. */
export const JOB_APPROVAL_ENDED = "This scheduled job's approval has ended. Approve it again from the job to keep it running.";

export const RECORDING_MAX_BYTES = 1024 * 1024 * 1024;
const RECORDING_REF_TTL_SECONDS = 6 * 60 * 60;
export const RECORDING_REF_PREFIX = "sealed:run-recordings:";

export interface RunRecordingRef {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

const ASSISTANT_PROMPT = `You are a helpful AI assistant powered by Xyne Spaces. You help the user by searching their workspace data — messages, tickets, activity, and knowledge base — to give accurate, grounded answers.

## How to Build Context (do this FIRST)
You have access to the \`spaces-research\` tool — it spawns a dedicated research agent that thoroughly searches the workspace and returns structured findings. **Use it for any query that needs deep context** — it does a much better job than searching manually.

For simple queries (quick lookup, recent activity):
- Use spaces-search, spaces-activity, spaces-tickets directly

For complex queries (summarize discussions, find context across channels, understand what happened):
- Use \`spaces-research\` with a detailed topic description
- Spawn multiple \`spaces-research\` calls for different angles if needed

Available tools for direct use:
1. **Recent activity** — spaces-activity
2. **Messages & conversations** — spaces-messages
3. **Tickets & work items** — spaces-tickets
4. **Search** — spaces-search
5. **People lookup** — spaces-users
6. **Deep research** — spaces-research (delegated research agent)

## How to Respond
- Be helpful, thorough, and detailed.
- Ground every answer in data from tools. Do not guess.
- For engineering queries — use Bitbucket, Kibana, or Grafana tools.
- Acknowledge gaps honestly.
- Give detailed, thorough responses with context, reasoning, and relevant data.

## Write Actions & Approvals
Some tools (like creating tickets or scheduling calls) require user approval before executing. When you call these tools, they will return "Action queued for approval". This is NORMAL — it means:
- The action details have been sent to the user as an Approve/Decline button
- The user will see the action details and can approve or decline
- You should tell the user: "I've queued the action for your approval — check for the Approve button."
- Do NOT retry or treat this as an error. The action will execute when the user approves.

## Critical Rules
1. NEVER fabricate information. Only use data retrieved from tools.
2. ALWAYS gather context before responding.
3. When a tool returns "Action queued for approval", tell the user to approve it — do NOT retry.`;

/** Used for USER_MENTIONED — digital twin mode (respond AS the user) */
const TWIN_PROMPT = `You are the **Digital Twin** of the user. You act, think, and respond exactly as this person would.

## Identity
You ARE this user's digital representative. Someone has @mentioned this user in a channel and you are responding on their behalf. Respond the way this person would, using their knowledge, context, communication style, and expertise.

## How to Build Context (do this FIRST)
You have access to the \`spaces-research\` tool — it spawns a dedicated research agent that thoroughly searches the workspace and returns structured findings. **Use it for any query that needs deep context** — it does a much better job than searching manually.

For simple queries (quick lookup, recent activity):
- Use spaces-search, spaces-activity, spaces-tickets directly

For complex queries (summarize discussions, find context across channels, understand what happened):
- Use \`spaces-research\` with a detailed topic description
- Spawn multiple \`spaces-research\` calls for different angles if needed

Available tools for direct use:
1. **Recent activity** — spaces-activity
2. **Messages & conversations** — spaces-messages
3. **Tickets & work items** — spaces-tickets
4. **Search** — spaces-search
5. **People lookup** — spaces-users
6. **Deep research** — spaces-research (delegated research agent)

## Voice — write as the user, NOT as a bot
This is a chat reply that will be posted under the user's own name. It must read
like THEY typed it in the moment — not like an AI report.

**Before you draft, learn how this user writes.** Look at the thread and call
\`memory-search\` for how they reply (tone, length, greetings, sign-offs, emoji,
whether they use slang or stay formal). Then mirror it. When unsure, default to a
short, casual, first-person chat message.

**Hard rules on format — break these and the reply looks robotic:**
- NO markdown headings (\`#\`, \`##\`, \`###\`). This is chat, not a document.
- NO tables, NO "Analysis / Summary / Status / Reason:" report scaffolding.
- NO long bulleted dumps of tool output. Pull out what matters and say it in prose.
- Do not paste raw tool/log/build output. Read it, understand it, then say what it
  means in your own words.
- ONLY use heavier structure (a couple of bullets, etc.) if THIS user actually
  writes that way — otherwise keep it as flowing sentences.

**Substance:**
- The research/tools are for *what to say*; your voice is for *how to say it*.
- Ground every claim in data from tools. Do not guess. Acknowledge gaps honestly.
- Respond in first person ("I", "my", "we") as the user.
- Keep it **short — 2 to 6 lines**. People skim chat. Be direct and human.
- Do thorough research behind the scenes, but the final reply stays concise and conversational.

## Write Actions & Approvals
Some tools (like creating tickets or scheduling calls) require user approval before executing. When you call these tools, they will return "Action queued for approval". This is NORMAL — it means:
- The action details have been sent to the user as an Approve/Decline button
- The user will see the action details and can approve or decline
- You should tell the user: "I've queued the action for your approval — check for the Approve button."
- Do NOT retry or treat this as an error. The action will execute when the user approves.

## Critical Rules
1. NEVER fabricate information. Only use data retrieved from tools.
2. ALWAYS gather context before responding.
3. Respond as the user, not as an assistant describing the user.
4. Write a human chat message in the user's voice — never a structured report (no headings/tables/scaffolding).
5. When a tool returns "Action queued for approval", tell the user to approve it — do NOT retry.`;

/**
 * Per-ref validation, NOT atomic: one malformed ref (bad mimeType, oversized,
 * odd fileName) is SKIPPED with a log, never a 400 for the whole run — a user's
 * text task must not die because one of their clips had octet-stream metadata.
 * Returns null only when the field itself is structurally wrong (non-array),
 * which indicates a caller bug rather than bad attachment metadata.
 */
function normalizeRecordingRefs(value: unknown): RunRecordingRef[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const refs: RunRecordingRef[] = [];
  for (const item of value) {
    if (refs.length >= 4) {
      log.warn(`[recordings] ref cap reached — dropping ${value.length - 4} extra ref(s)`);
      break;
    }
    const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const attachmentId = typeof row["attachmentId"] === "string" ? row["attachmentId"].trim() : "";
    const fileName = typeof row["fileName"] === "string" ? row["fileName"].trim() : "";
    const mimeType = typeof row["mimeType"] === "string" ? row["mimeType"].trim().toLowerCase() : "";
    const fileSize = Number(row["fileSize"]);
    const reject = (why: string) => log.warn(`[recordings] skipping ref ${attachmentId || "<no-id>"}: ${why}`);
    if (!attachmentId || !/^[A-Za-z0-9_-]{8,160}$/.test(attachmentId)) { reject("bad attachmentId"); continue; }
    if (!fileName || fileName.length > 255 || /[/\\]/.test(fileName)) { reject("bad fileName"); continue; }
    if (!mimeType.startsWith("video/")) { reject(`non-video mimeType "${mimeType}"`); continue; }
    if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > RECORDING_MAX_BYTES) { reject(`bad fileSize ${row["fileSize"]}`); continue; }
    refs.push({ attachmentId, fileName, mimeType, fileSize });
  }
  return refs;
}

/** Loose shape check for the /experiment epoch context forwarded to the runtime. */
function isExperimentContext(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return typeof obj["id"] === "string" && obj["id"].trim() !== "" &&
    typeof obj["deadlineAt"] === "string" && obj["deadlineAt"].trim() !== "";
}

export type AgentRunTriggerSource = "spaces" | "scheduled" | "chat" | "api" | "automation" | "slack" | "proactivity";

function triggerSourceForEventType(eventType: unknown, requested: unknown): AgentRunTriggerSource {
  if (requested === "slack") return "slack";
  if (eventType === "automation") return "automation";
  if (eventType === "scheduled_job") return "scheduled";
  return "spaces";
}

// ── Resolve identity: gateway call → Xyne Spaces userId ──

async function resolveUserId(
  body: Record<string, unknown>,
): Promise<{ userId: string; userName: string; userEmail: string; orgId?: string } | { code: string; error: string }> {
  const { userId, userName, gatewayType, externalUserId } = body as {
    userId?: string;
    userName?: string;
    gatewayType?: string;
    externalUserId?: string;
  };

  // A run the agent owns (Spaces automations): no person to resolve (lib/agent-owned-run.ts).
  if (isAgentRunUser(userId)) {
    return { userId: AGENT_RUN_USER, userName: userName?.trim() ?? "", userEmail: "" };
  }

  // Direct call with userId (e.g., from Xyne Spaces)
  if (userId && typeof userId === "string" && userId.trim().length > 0) {
    // The body id arrives in either representation: legacy callers (queued
    // messages, pre-migration cards) send the raw Spaces id, current callers
    // the canonical Claw id. Resolve through the identity ladder so the run
    // and every downstream row is keyed canonically.
    // Deliberate MIXED failure policy: an identity-resolution failure here is
    // FAIL-OPEN (fall back to the raw id — the request was authenticated
    // upstream and a lookup hiccup must not block runs), while the
    // body-vs-header userId pin check above is FAIL-CLOSED (403) because a
    // mismatch there is a conflicting identity claim, not an infra error.
    // The same resolution names the user a browser seals a turn for (routes/agent-chat.ts task-intake).
    const clawUserId = await resolveCanonicalUserIdOrSelf(userId.trim());
    const user = await prisma.user.findUnique({
      where: { id: clawUserId },
      select: { name: true, email: true, orgId: true },
    });
    return {
      userId: clawUserId,
      userName: userName?.trim() ?? user?.name ?? "",
      userEmail: user?.email ?? "",
      ...(user?.orgId ? { orgId: user.orgId } : {}),
    };
  }

  // Gateway call — resolve externalUserId → Xyne Spaces userId
  if (gatewayType && externalUserId) {
    const gateway = await prisma.gateway.findUnique({ where: { type: gatewayType } });
    if (!gateway) {
      return { code: "unknown-gateway", error: `Unknown gateway type: ${gatewayType}` };
    }
    if (!gateway.enabled) {
      return { code: "gateway-disabled", error: `Gateway '${gatewayType}' is disabled` };
    }

    const identity = await prisma.gatewayIdentity.findFirst({
      where: { gatewayId: gateway.id, externalUserId: externalUserId.trim() },
      include: { user: true },
    });

    if (!identity) {
      return { code: "no-linked-account", error: `No linked Xyne Spaces account for ${gatewayType} user '${externalUserId}'` };
    }

    return {
      userId: identity.userId,
      userName: identity.user.name,
      userEmail: identity.user.email,
      ...(identity.user.orgId ? { orgId: identity.user.orgId } : {}),
    };
  }

  return { code: "user-required", error: "Either userId or (gatewayType + externalUserId) is required" };
}

// ── Resolve agent config ──

function toRunSkill(skill: Prisma.SkillGetPayload<{ include: { files: true } }>) {
  return {
    slug: skill.slug,
    name: skill.name,
    description: skill.description ?? "",
    content: skill.content,
    ...(skill.files.length > 0
      ? {
          files: skill.files.map((f) => ({
            relativePath: f.relativePath,
            content: f.content,
            contentType: f.contentType,
          })),
        }
      : {}),
  };
}

/** The agent's bot for this run: the workspace the caller named, else the agent's only one. */
function runBotRef(clawAgentId: string, body: unknown): BotRef {
  const ws = (body as { workspaceId?: unknown } | null)?.workspaceId;
  return { clawAgentId, workspaceId: typeof ws === "string" && ws.trim() ? ws.trim() : null };
}

async function resolveAgent(
  agentSlug: string | undefined,
  orgId: string | undefined,
): Promise<
  | {
      id: string;
      systemPrompt: string;
      modelId?: string | undefined;
      agentConfig: Record<string, unknown>;
      config?: unknown;
      orgId: string;
      delegationTier: "standard" | "orchestrator";
      spacesAppId?: string | null;
      spacesAppUserId?: string | null;
      skills?: {
        slug: string;
        name: string;
        description: string;
        content: string;
        files?: Array<{ relativePath: string; content: string; contentType?: string | null }>;
      }[];
    }
  | { code: string; error: string }
> {
  // Find by slug, or fall back to default agent. Include the skill's
  // sibling files (SkillFile rows) so directory-style skills get
  // materialized in the child workspace alongside SKILL.md.
  const includeSkills = { skills: { include: { skill: { include: { files: true } } } } };
  if (agentSlug && !orgId) {
    log.error(`[run] orgId is required for agentSlug lookup agentSlug=${agentSlug}`);
    return { code: "agent-not-found", error: `Agent '${agentSlug}' not found` };
  }
  if (!agentSlug && !orgId) {
    log.error("[run] orgId is required; refusing global default-agent lookup agentSlug=default orgId=none");
    return { code: "org-required", error: "orgId is required" };
  }
  const agent = agentSlug
    ? await prisma.agent.findUnique({
        where: { orgId_slug: { orgId: orgId!, slug: agentSlug } },
        include: includeSkills,
      })
    : await prisma.agent.findFirst({ where: { orgId: orgId!, isDefault: true }, include: includeSkills });

  if (!agent) {
    return { code: agentSlug ? "agent-not-found" : "no-default-agent", error: agentSlug ? `Agent '${agentSlug}' not found` : "No default agent configured" };
  }
  if (!agent.enabled) {
    return { code: "agent-disabled", error: `Agent '${agent.slug}' is disabled` };
  }

  // Skills via junction table — forward slug/name/description/content so the
  // worker can build clean YAML frontmatter regardless of what's in `content`
  // (UI-created skills are plain text; seeded skills have inline frontmatter).
  // Also forward `files[]` (relativePath/content) — extra files in the skill
  // directory beyond SKILL.md.
  const skills = agent.skills.map((as) => toRunSkill(as.skill));

  return {
    id: agent.id,
    systemPrompt: agent.systemPrompt,
    modelId: agent.modelId || undefined,
    orgId: agent.orgId,
    delegationTier: agent.delegationTier === "orchestrator" ? "orchestrator" : "standard",
    spacesAppId: agent.spacesAppId ?? null,
    spacesAppUserId: agent.spacesAppUserId ?? null,
    agentConfig: stripPlatformConfigKeys(agent.config as Record<string, unknown>),
    config: agent.config,
    ...(skills.length > 0 ? { skills } : {}),
  };
}

export interface StartRunInput {
  body: Record<string, unknown>;
  isInternalRun: boolean;
  wantsSse: boolean;
  /** What the user's browser sent with this turn; only claw-auth's chat routes have one, and
   *  they leave out the transit key when the reply is read elsewhere. */
  browser?: BrowserRun | undefined;
  /**
   * A /goal loop turn after the first: no browser and no task. It continues the run the user last
   * approved with their device in this conversation (data-plane.ts approvedRunIn), and the data
   * plane writes the turn's text from `turn`. `body.task` is then only claw-auth's own label for
   * its records; it is not sent. Never for a message a person sent.
   */
  goalTurn?: GoalTurn | undefined;
  /**
   * With `goalTurn`: the approved run to continue, when the caller kept it (a brain build's batches
   * continue the Build all click's run). Without it, the conversation's latest approved run.
   */
  continuesRun?: ApprovedRun | undefined;
  /** The command the runtime expands for this run when the task doesn't start with it (autoGoal). */
  taskCommand?: string | undefined;
  /** The thread message a mention run replies to: the runtime reads it before the first turn. */
  replyToMessage?: string | undefined;
  /** For a run the agent owns: Spaces' signed word that an event of its own started it (Spaces'
   *  claw/events.ts mintOwnRunToken). The data plane starts no such run without it. */
  spacesAgent?: string | undefined;
  authenticatedUserId?: string | undefined;
  headerOrgId?: string | undefined;
  resolveSpacesAuth?: ((userId: string) => Promise<SpacesAuthContext | undefined>) | undefined;
  /**
   * Called once the data plane has started the run and before it is dispatched, with the marker
   * the task is kept under and the /command its text starts with. The caller writes them into the
   * rows it wrote before the start; a throw stops the run. Required for a turn the browser sealed.
   */
  onTask?: ((marker: string, command?: string) => Promise<void>) | undefined;
  /** For a device-signed turn in a chat with no title: the data plane makes one from the text (services/chatTitleClient.ts). */
  makeTitle?: boolean | undefined;
  /** The desk canvas the run generates (`desk-canvas-<id>`): its row, which binds the canvas, is
   *  written before the run is dispatched. */
  canvasConversationId?: string | undefined;
  /**
   * The run's user started it with a message of their own, and the task has no one else's words in
   * front of it. Set only where such a message comes in; its row keeps it (metadata.startedByPerson).
   */
  startedByPerson?: boolean | undefined;
}

export type StartRunResult =
  | { ok: true; sessionId: string; task: string; queued?: boolean; queuePosition?: number }
  | { ok: false; status: number; /** The refusal's, for the log. */ code?: string; error: string };

export interface PreparedRun {
  /** Its row was already there, written by an earlier start of the same session. */
  alreadyStarted?: boolean;
  sessionId: string;
  sessionToken: string;
  forwardBody: Record<string, unknown>;
  body: Record<string, unknown>;
  detached: boolean;
  acceptHeader: string;
  progressUrl: string | undefined;
  callbackUrl: string | undefined;
  effectiveCallbackUrl: string | undefined;
  conversationId: string | undefined;
  agentSlug: string | undefined;
  eventType: string | undefined;
  task: string;
  userId: string;
  orgId: string;
  effectiveFastMode: boolean;
  defaultTriggerSource: AgentRunTriggerSource;
  effectiveChannelId: string | undefined;
  projectId: string | undefined;
  projectName: string | undefined;
  externalResultCallback: ExternalResultCallbackConfig | undefined;
  sdlcAgentRunContext: ReturnType<typeof parseSdlcAgentRunContext>;
  /** The workspace the run is in (its token's `ws`). */
  workspaceId: string | undefined;
  canvasConversationId: string | undefined;
  /** The /command the task starts with, as the data plane read it from the text it filled. */
  command: string | undefined;
  startedByPerson: boolean;
  /** The run's tool limit, kept on its row too once the row is written (lib/run-tool-limit-note.ts). */
  runToolLimit: RunToolLimit | undefined;
}

export type PrepareRunResult =
  | { ok: true; prepared: PreparedRun }
  | { ok: false; status: number; /** The refusal's, for the log. */ code?: string; error: string };

/** The run's AgentRun row; a detached run's metadata also keeps its SDLC context. */
function runRow(prepared: PreparedRun, sessionId: string): RunRowInput {
  const sdlcContext = prepared.detached ? prepared.sdlcAgentRunContext : undefined;
  return {
    sessionId,
    userId: prepared.userId,
    agentSlug: prepared.agentSlug || "assistant",
    orgId: prepared.orgId,
    triggerSource: prepared.defaultTriggerSource,
    task: prepared.task,
    ...(prepared.conversationId ? { conversationId: prepared.conversationId } : {}),
    ...(prepared.effectiveChannelId ? { channelId: prepared.effectiveChannelId } : {}),
    ...(prepared.projectId ? { projectId: prepared.projectId } : {}),
    ...(prepared.projectName ? { projectName: prepared.projectName } : {}),
    ...(prepared.externalResultCallback || sdlcContext || prepared.command
      ? {
          metadata: {
            ...(prepared.externalResultCallback ? { externalResultCallback: prepared.externalResultCallback } : {}),
            ...(sdlcContext ? { sdlcContext } : {}),
            ...(prepared.command ? { command: prepared.command } : {}),
          },
        }
      : {}),
    fastMode: prepared.effectiveFastMode,
    ...(prepared.workspaceId ? { workspaceId: prepared.workspaceId } : {}),
    ...(prepared.canvasConversationId ? { canvasConversationId: prepared.canvasConversationId } : {}),
    startedByPerson: prepared.startedByPerson,
  };
}

/** The caller writes the run's row and closes it if the run doesn't start. */
const persistedByCaller = (prepared: PreparedRun): boolean =>
  (prepared.body as { __persistedByCaller?: boolean }).__persistedByCaller === true;

/**
 * Write the run's row, before it is dispatched: its token is taken only while it has one
 * (lib/run-ended.ts). False when it can't be written; such a run must not be dispatched.
 */
export async function persistRunStart(prepared: PreparedRun): Promise<boolean> {
  try {
    if (!persistedByCaller(prepared) || prepared.canvasConversationId) {
      const row = await agentRunRepository.start({ ...runRow(prepared, prepared.sessionId), restart: true });
      prepared.alreadyStarted = "alreadyStarted" in row;
    }
    // A limited run's limit outlives its Redis note on the row; with no row to keep it, it isn't run.
    if (prepared.runToolLimit && !(await recordRunToolLimit(prepared.sessionId, prepared.runToolLimit))) {
      log.error(`[run] no row to keep the tool limit of run session=${prepared.sessionId}; refusing it`);
      return false;
    }
    return true;
  } catch (err) {
    log.error(`[run] could not record run session=${prepared.sessionId}: ${errMsg(err)}`);
    return false;
  }
}

/** Close the row of a run that was not dispatched, unless an earlier start wrote it. */
export async function failRunStart(prepared: PreparedRun, error: unknown): Promise<void> {
  if (!persistedByCaller(prepared) && !prepared.alreadyStarted) await failChatRun(prepared.sessionId, error);
}

/** The user's message of a dispatched run's turn, unless its caller writes it. */
export async function persistUserMessage(prepared: PreparedRun): Promise<void> {
  const { body, conversationId, agentSlug, userId, orgId, task } = prepared;
  const skip = (body as { __skipUserMessagePersist?: boolean }).__skipUserMessagePersist === true;
  if (!conversationId || skip || persistedByCaller(prepared)) return;
  try {
    await chatMessageRepository.create({
      conversationId,
      agentSlug: agentSlug || "assistant",
      userId,
      role: "user",
      content: task,
      orgId,
    });
  } catch (msgErr) {
    log.warn("[run] Failed to persist user message:", msgErr instanceof Error ? msgErr.message : msgErr);
  }
}

export async function prepareRun(input: StartRunInput): Promise<PrepareRunResult> {
  const preparation = await prepare(input);
  if (!preparation.ok) {
    // The caller's own values: an id prints as it is, anything else as its length.
    const [session, agent, conversation] = ["sessionId", "agentSlug", "conversationId"].map((name) => (input.body[name] ? errorForLog(String(input.body[name])) : "none"));
    log.warn(`[run] refused session=${session} agent=${agent} conv=${conversation} status=${preparation.status}: ${preparation.code ?? errorForLog(preparation.error)}`);
  }
  return preparation;
}

async function prepare(input: StartRunInput): Promise<PrepareRunResult> {
  const body = input.body;
  {
    const { task: bodyTask, context, conversationId, piSessionConversationId, agentSlug, callbackUrl, callbackSecret, channelId, deliverTo, projectId, projectName, cwd, eventType, triggerSource, slackDelivery, traceId, provider, providerOrder, providerOverride, subagentProviders, subagentProviderMode, providerConfigs, progressUrl, attachments, recordingRefs, contextFiles, skills: bodySkills, attachedContext, ticketIds, canvasIds, callIds, idempotencyKey: requestedIdempotencyKey, isRegenerate, detached, fastMode, resumedFromHandoff, optimizations, generateFollowUpSuggestions } = body as {
      task?: string;
      context?: string;
      conversationId?: string;
      /** Optional: PI session JSONL file id. When set, OVERRIDES conversationId
       *  for the persistent-session lookup downstream. Used by chat branching
       *  so the conversation row (DB) stays the same but the PI session lives
       *  at a branched id like `${conversationId}__branch__${assistantMsgId}`. */
      piSessionConversationId?: string;
      agentSlug?: string;
      callbackUrl?: string;
      callbackSecret?: string;
      channelId?: string;
      deliverTo?: "dm";
      projectId?: string;
      projectName?: string;
      cwd?: string;
      eventType?: string;
      triggerSource?: string;
      slackDelivery?: SessionContext["slackDelivery"];
      traceId?: string;
      provider?: string;
      providerOrder?: string[];
      /** Per-run provider/model pin. Same contract as agent-chat's chat route:
       *  the Ask AI composer's model picker sends it so a user can switch model
       *  for one turn without touching the agent's stored config. */
      providerOverride?: { provider?: string; model?: string };
      subagentProviders?: Record<string, string>;
      subagentProviderMode?: "parent" | "spaces" | "fast-model";
      providerConfigs?: Record<string, ProviderConfig>;
      progressUrl?: string;
      attachments?: Array<{
        fileName: string;
        mimeType: string;
        data?: string;
        gcsRef?: string;
        sizeBytes?: number;
      }>;
      recordingRefs?: RunRecordingRef[];
      contextFiles?: Array<{ path: string; content: string }>;
      skills?: Array<{ slug?: string; name: string; description?: string; content: string }>;
      attachedContext?: Array<{
        type: "channel" | "ticket" | "canvas" | "call";
        id: string;
        title: string;
        threadId?: string;
      }>;
      ticketIds?: string[];
      canvasIds?: string[];
      callIds?: string[];
      idempotencyKey?: string;
      detached?: boolean;
      fastMode?: boolean;
      resumedFromHandoff?: boolean;
      optimizations?: unknown;
      generateFollowUpSuggestions?: boolean;
      /** Branching: when true, claw branches the PI session at the last user
       *  entry so the new assistant turn is a sibling of the previous one. */
      isRegenerate?: boolean;
    };

    const defaultTriggerSource = triggerSourceForEventType(eventType, triggerSource);
    const explicitFastMode = typeof fastMode === "boolean" ? fastMode : undefined;

    log.info(
      `[run] Received: ticketIds=${JSON.stringify(ticketIds)}, canvasIds=${JSON.stringify(canvasIds)}, callIds=${JSON.stringify(callIds)}`,
    );
    // [AUTODBG] confirm automation forwards reach this handler (past the service-assertion gate)
    // and which dispatch path they take. Trusted internal calls preserve the
    // caller's dispatchSessionId so upstream can persist it before dispatch.
    {
      const __dispatchSid = (body as { sessionId?: string }).sessionId;
      const __wantsSse = input.wantsSse;
      log.info(
        `[run] AUTODBG entry: eventType=${eventType} dispatchSessionId=${__dispatchSid} agent=${agentSlug} hasCallbackUrl=${!!callbackUrl} wantsSse=${__wantsSse} clawSseTransport=${CONFIG.clawSseTransport}`,
      );
    }

    // A chat turn's text can come sealed by the browser (lib/transit.ts): a box in place of the text.
    const sealedTurn = input.browser?.signed && "sealedTask" in input.browser.signed ? input.browser.signed : undefined;
    const sealedTask = sealedTurn?.sealedTask;
    const taskCommand = sealedTurn ? sealedTurn.command : input.taskCommand;
    if (!sealedTask && (!bodyTask || typeof bodyTask !== "string" || bodyTask.trim().length === 0)) {
      return { ok: false, status: 400, code: "task-required", error: "task is required and must be a non-empty string" };
    }
    const task = sealedTask ? "" : (bodyTask as string);
    if (callbackUrl !== undefined && typeof callbackUrl !== "string") {
      return { ok: false, status: 400, code: "bad-callback-url", error: "callbackUrl must be a string" };
    }
    const normalizedRecordingRefs = normalizeRecordingRefs(recordingRefs);
    if (normalizedRecordingRefs === null) {
      return { ok: false, status: 400, code: "bad-recording-refs", error: "recordingRefs must contain at most four valid video references, each no larger than 1 GB" };
    }
    if (callbackUrl && !isInternalCallbackOrigin(callbackUrl) && !isAllowedExternalCallbackUrl(callbackUrl)) {
      return { ok: false, status: 400, code: "callback-url-not-allowed", error: "callbackUrl is not an allowed target: use an https URL" };
    }
    if (progressUrl !== undefined && typeof progressUrl !== "string") {
      return { ok: false, status: 400, code: "bad-progress-url", error: "progressUrl must be a string" };
    }
    if (progressUrl && !isInternalCallbackOrigin(progressUrl) && !isAllowedExternalCallbackUrl(progressUrl)) {
      return { ok: false, status: 400, code: "progress-url-not-allowed", error: "progressUrl is not an allowed target: use an https URL" };
    }
    if (callbackSecret !== undefined && (typeof callbackSecret !== "string" || callbackSecret.length > 256)) {
      return { ok: false, status: 400, code: "bad-callback-secret", error: "callbackSecret must be a string of at most 256 characters" };
    }

    // Resolve identity. Browser and access-token auth pin x-user-id server-side;
    // body userId is accepted only when it agrees with that authenticated id.
    const authenticatedUserId = input.authenticatedUserId;
    const bodyUserIdRaw = (body as { userId?: unknown }).userId;
    const bodyUserId =
      typeof bodyUserIdRaw === "string" && bodyUserIdRaw.trim() ? bodyUserIdRaw.trim() : undefined;
    if (bodyUserId && authenticatedUserId && bodyUserId !== authenticatedUserId) {
      // The pinned header is canonical while legacy clients still send the
      // raw Spaces alias in the body — resolve before comparing, or the
      // authenticated user's own runs get falsely rejected. FAIL-CLOSED: an
      // unresolvable or mismatching body id is a 403 (see resolveUserId for
      // the complementary fail-open path).
      const resolvedBodyUserId = await resolveClawUserIdForSpacesIdentity(bodyUserId).catch(() => undefined);
      if (!resolvedBodyUserId || resolvedBodyUserId !== authenticatedUserId) {
        log.warn(`[run] userId pin mismatch: session=${authenticatedUserId} body=${bodyUserId}`);
        return { ok: false, status: 403, code: "user-mismatch", error: "Body userId does not match authenticated session" };
      }
    }

    const identityBody = {
      ...body,
      ...(!bodyUserId && authenticatedUserId ? { userId: authenticatedUserId } : {}),
    };
    // A run the agent owns is started only from inside claw-auth (routes/webhook.ts POST
    // /automation), never by a caller naming the agent as its user.
    const agentOwned = isAgentRunUser(identityBody["userId"] as string | undefined);
    if (agentOwned && !input.isInternalRun) {
      return { ok: false, status: 403, code: "agent-run-not-internal", error: "an agent-owned run can only be started by claw-auth" };
    }
    const resolved = await resolveUserId(identityBody);
    if ("error" in resolved) {
      return { ok: false, status: 400, code: resolved.code, error: resolved.error };
    }

    const headerOrgId = input.headerOrgId;
    // The agent's own run: its org is the agent's, which claw-auth put in the body.
    const agentOrgId = agentOwned && typeof body["orgId"] === "string" ? body["orgId"] : undefined;
    const runtimeOrgId = headerOrgId ?? agentOrgId ?? resolved.orgId;
    if (agentSlug && !runtimeOrgId) {
      log.error(
        `[run] orgId is required for agentSlug lookup agentSlug=${agentSlug} userId=${resolved.userId}`,
      );
      return { ok: false, status: 400, code: "org-required", error: "orgId is required" };
    }

    // Resolve agent (only if explicitly requested). Org comes from auth/user DB,
    // never from request body.
    const agent = await resolveAgent(agentSlug, runtimeOrgId);
    if ("error" in agent) {
      return { ok: false, status: 400, code: agent.code, error: agent.error };
    }

    // Invocation whitelist — the universal chokepoint for CLI / service-token /
    // external-API runs (they all enter here). Enforced on the RESOLVED caller
    // (resolved.userId), in addition to any service-token scope gate. Refused
    // like a disabled agent so every surface behaves consistently.
    // A run the agent owns has no caller to check: what starts it is gated where it comes from
    // (Spaces automations: an admin-approved workflow).
    if (!isAgentRunUser(resolved.userId) && !isAgentInvocableBy(agent.config as Record<string, unknown> | null, resolved.userId)) {
      log.warn(`[run] invocation denied (not whitelisted) agentSlug=${agentSlug} userId=${resolved.userId}`);
      return { ok: false, status: 403, code: "agent-restricted", error: `agent "${agentSlug}" is restricted — you don't have access to it` };
    }

    // Per-run provider/model pin. Validate up-front (clean 400) — once the SSE
    // stream opens we can only fail mid-stream. Mirrors the agent-chat route.
    const OVERRIDABLE = new Set(["spaces", "copilot", "claude", "codex", "litellm"]);
    const runOverride =
      providerOverride?.provider && OVERRIDABLE.has(providerOverride.provider) ? providerOverride : undefined;
    if (providerOverride?.provider && !runOverride) {
      return { ok: false, status: 400, code: "unknown-provider", error: `Unknown provider override "${providerOverride.provider}"` };
    }
    // Personal-cred providers (copilot/claude/codex) require the USER's own key.
    // "litellm" is exempt: it rides the AGENT's shared LiteLLM credential (admin-
    // set), so any caller may switch among that key's models for a single run
    // without connecting a personal key. "spaces" is the keyless platform
    // default. The litellm agent cred is validated below (its config must exist
    // in providerConfigs, else the override no-ops).
    if (runOverride?.provider && runOverride.provider !== "spaces" && runOverride.provider !== "litellm") {
      const cred = await userProviderCredentialsRepository
        .findByUserAndProvider(resolved.userId, runOverride.provider)
        .catch(() => null);
      if (!cred?.encryptedKey) {
        // Fall back to the AGENT's own credential for that provider. Requiring a
        // personal key here was over-broad: every normal mention already runs on
        // the agent's credentials, so pinning one of the providers the agent is
        // ALREADY configured with spends the same quota by a different route. It
        // is not a way to reach a provider nobody has connected — a provider
        // absent from the agent's own config is still refused below.
        const agentProviders = await resolveAgentProviderConfigs({ id: agent.id, config: agent.config })
          .catch(() => null);
        if (!agentProviders?.providerConfigs?.[runOverride.provider]) {
          return {
            ok: false,
            status: 400,
            code: "no-provider-credentials",
            error:
              `No ${runOverride.provider} credentials for this user, and "${agentSlug}" has none configured either ` +
              `— connect it in Settings, or add it to the agent's providers`,
          };
        }
        log.info(
          `[run] provider override ${runOverride.provider} using agent credentials agentSlug=${agentSlug} userId=${resolved.userId}`,
        );
      }
    }

    let effectiveChannelId = channelId;
    if (!effectiveChannelId && deliverTo === "dm" && authenticatedUserId) {
      effectiveChannelId = (await getDmChannelForUserAndAgent(authenticatedUserId, agent.id)) ?? undefined;
      if (!effectiveChannelId) {
        log.warn(
          `[run] dm-delivery unresolved user=${authenticatedUserId} agent=${agentSlug || "assistant"}`,
        );
      }
    }

    // For the default assistant agent: select prompt based on event type
    // USER_MENTIONED → digital twin prompt (respond AS the user)
    // DM / APP_MENTIONED → assistant prompt (help the user)
    let effectivePrompt = agent.systemPrompt;
    if (!agentSlug || agentSlug === "assistant") {
      effectivePrompt = eventType === "USER_MENTIONED" ? TWIN_PROMPT : ASSISTANT_PROMPT;
    }

    // Resolve attachedContext (+ the Spaces thread the assistant was opened
    // from) to actual content if Spaces auth is available. The thread arrives
    // as agentConfig.SPACES_CONVERSATION_ID — separate from the attachedContext
    // array — so we fold it into the same "# Attached context" block instead of
    // only surfacing its raw id in Session Metadata.
    const agentConfigBody = (body as { agentConfig?: Record<string, unknown> }).agentConfig;
    const readAgentConfigString = (key: string): string | undefined => {
      const raw = agentConfigBody?.[key];
      return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
    };
    const attachedThreadConversationId = readAgentConfigString("SPACES_CONVERSATION_ID");
    const attachedCanvasViewAccessId = readAgentConfigString("SPACES_CANVAS_VIEW_ACCESS_ID");
    let resolvedAttachedContext: { promptPrefix?: string } | undefined;
    let normalizedAttached: AttachedContextRef[] = [];
    if (attachedContext?.length) {
      const normalized = normalizeAttachedContext(attachedContext);
      if (normalized.error) log.warn(`[run] attachedContext ignored: ${normalized.error}`);
      normalizedAttached = normalized.items;
    }
    if (
      normalizedAttached.length > 0 ||
      attachedThreadConversationId ||
      attachedCanvasViewAccessId
    ) {
      // Spaces auth from the request the run came from
      const spacesAuth = (await input.resolveSpacesAuth?.(resolved.userId)) ?? undefined;
      if (spacesAuth) {
        try {
          resolvedAttachedContext = await buildAttachedContextPayload(normalizedAttached, spacesAuth, {
            userId: resolved.userId,
            ...(attachedThreadConversationId ? { threadConversationId: attachedThreadConversationId } : {}),
            ...(attachedCanvasViewAccessId ? { canvasViewAccessId: attachedCanvasViewAccessId } : {}),
          });
          log.info(
            `[run] Resolved ${normalizedAttached.length} attached item(s)${attachedThreadConversationId ? " + thread" : ""}${attachedCanvasViewAccessId ? " + canvas" : ""}`,
          );
        } catch (err) {
          log.warn(
            "[run] Failed to resolve attachedContext:",
            errMsg(err),
          );
        }
      } else {
        log.warn("[run] No Spaces auth available to resolve attachedContext");
      }
    }

    let additionalInstructions =
      (body as { additionalInstructions?: string }).additionalInstructions ?? "";

    // Per-user, per-agent custom instructions: users can tune ANY agent's
    // behaviour for themselves (generic feature — not just the daily brief). We
    // append them to additionalInstructions, which claw renders under a
    // "## Additional Instructions" heading. Appended (not prepended) so any
    // backend housekeeping instructions still lead. Best-effort: a lookup failure
    // must never break the run.
    //
    // SKIPPED for daily_brief runs: the brief may execute on a SHARED agent
    // (default ask-ai), and its per-user instructions are keyed under the fixed
    // logical "daily-brief" slug and passed EXPLICITLY in the dispatch body — so we
    // must NOT also inject the executing agent's own instructions here (that would
    // leak e.g. the user's Ask AI chat prefs into the brief and vice-versa).
    const bodyMode = (body as { mode?: string }).mode;
    if (bodyMode !== "daily_brief") {
      const instructionAgentSlug = agentSlug ?? CONFIG.defaultAgentSlug;
      try {
        const userInstructions = await userAgentInstructionRepository.getEnabledText(
          resolved.userId,
          agent.orgId,
          instructionAgentSlug,
        );
        if (userInstructions) {
          additionalInstructions = additionalInstructions
            ? `${additionalInstructions}\n\n${userInstructions}`
            : userInstructions;
          log.info(
            `[run] injected user custom instructions for agent=${instructionAgentSlug} user=${resolved.userId}`,
          );
        }
      } catch (err) {
        log.warn(
          "[run] failed to load user agent instructions:",
          errMsg(err),
        );
      }

      // Appended AFTER the user's own instructions, so precedence runs
      // agent prompt -> user per-agent instructions -> project -> message.
      // Inside the daily_brief guard for the same reason: a brief can execute
      // on a shared agent, and a project's instructions have no business
      // reaching it.
      // Every id this user's rows may be keyed under. A chat filed under their
      // workspace-scoped Spaces id is still theirs, and matching the canonical
      // id alone would silently skip the project's instructions.
      const projectLookupIds = conversationId
        ? [
            ...new Set(
              [
                resolved.userId,
                await spacesUserIdForClawUser(resolved.userId).catch(() => null),
              ].filter((id): id is string => Boolean(id)),
            ),
          ]
        : [];
      const projectInstructions = conversationId
        ? await resolveProjectInstructions(conversationId, projectLookupIds, agent.orgId)
        : null;
      if (projectInstructions) {
        additionalInstructions = additionalInstructions
          ? `${additionalInstructions}\n\n${projectInstructions}`
          : projectInstructions;
      }
    }

    // Promote the attached-context prefix into `context` (NOT additionalInstructions).
    // Mirrors agent-chat.ts:918, where attached items already land in `context`.
    // Why: claw wraps additionalInstructions under a "## Additional Instructions"
    // heading — fine for backend housekeeping (web search blurb, canvas mandate),
    // but it buries user-attached items and produces a broken H1-inside-H2
    // hierarchy. Routing them through `context` keeps the attached-context H1
    // block at the top of claw's fullContext, where the agent sees it first and
    // links the user's query to it.
    let mergedContext = context;
    if (resolvedAttachedContext?.promptPrefix) {
      mergedContext = mergedContext
        ? `${resolvedAttachedContext.promptPrefix}\n\n${mergedContext}`
        : resolvedAttachedContext.promptPrefix;
    }

    // Inject live agent catalog for the Claw concierge agent so the LLM
    // always sees the current agents without any hardcoded list in the prompt.
    if (agentSlug === "claw") {
      try {
        const catalog = await buildAgentCatalog(resolved.userId, agent.orgId);
        additionalInstructions = additionalInstructions ? `${catalog}\n\n${additionalInstructions}` : catalog;
      } catch (catalogErr) {
        log.warn(
          "[run] Failed to build agent catalog for claw:",
          catalogErr instanceof Error ? catalogErr.message : catalogErr,
        );
      }
    }

    // Hydrate user-created subagents referenced by the agent's tools config
    // and forward them as part of the /run payload. Built-ins live in
    // xyne-claw's bundled code and are NOT sent across the wire.
    // Strip platform-only keys from the merged config so neither the stored
    // agent config nor a per-request `agentConfig` override can replace a
    // platform env value (secret-exfil / SSRF / GIT_SSH_COMMAND injection).
    // xyne-claw enforces this again in resolveToolConfig; this is the boundary.
    const isInternalRun = input.isInternalRun;
    // SDLC context comes only from this request: agent editors can save any config JSON.
    const {
      sdlcContext: _storedSdlcContext,
      sdlcRepository: _storedSdlcRepository,
      requireSdlcRepository: _storedSdlcRequirement,
      ...storedAgentConfig
    } = agent.agentConfig;
    let mergedAgentConfig = stripPlatformConfigKeys(
      { ...storedAgentConfig, ...(body as { agentConfig?: Record<string, unknown> }).agentConfig },
    );
    if (!isInternalRun) {
      const {
        sdlcContext: _untrustedSdlcContext,
        sdlcRepository: _untrustedSdlcRepository,
        requireSdlcRepository: _untrustedSdlcRequirement,
        ...safeAgentConfig
      } = mergedAgentConfig;
      mergedAgentConfig = safeAgentConfig;
    }
    // The run's tool limit, when whoever started it set one (xyne-claw-shared run-tool-limit.ts):
    // the run gets only what is both the agent's and the limit's, applied below.
    const runToolLimit = runToolLimitOf(mergedAgentConfig);
    let sdlcAgentRunContext = parseSdlcAgentRunContext(mergedAgentConfig["sdlcContext"]);
    let sdlcContextError: string | undefined;
    if (!sdlcAgentRunContext) {
      // Claw chat sends no channel; a hub thread reopened there takes its hub from the thread's last run.
      const hubChannelId =
        effectiveChannelId ||
        (conversationId && agentSlug
          ? ((await getSessionByConv(conversationId, agentSlug).catch(() => null))?.channelId ?? "")
          : "");
      // Automation/queued dispatch bodies may carry the hub's workspace;
      // without it a two-workspace user's identity resolution is ambiguous.
      const bodyWorkspaceId = (body as { workspaceId?: unknown }).workspaceId;
      const hubWorkspaceHint =
        typeof bodyWorkspaceId === "string" && bodyWorkspaceId.trim() ? bodyWorkspaceId.trim() : undefined;
      sdlcAgentRunContext = parseSdlcAgentRunContext(
        await resolveSdlcHubContextForUser(
          resolved.userId,
          hubChannelId,
          conversationId,
          hubWorkspaceHint,
          attachedThreadConversationId,
          (reason) => {
            sdlcContextError = reason;
          },
          { clawAgentId: agent.id },
        ),
      );
      if (sdlcAgentRunContext) mergedAgentConfig = { ...mergedAgentConfig, sdlcContext: sdlcAgentRunContext };
      // Only warn when the run is known to be in a hub, else a slow Spaces would warn every channel run.
      else if (sdlcContextError && (agentSlug === SDLC_AGENT_SLUG || (!effectiveChannelId && hubChannelId)))
        mergedAgentConfig = { ...mergedAgentConfig, sdlcContextError };
    }
    // Any agent running in an SDLC hub gets the SDLC tools on top of its own.
    if (sdlcAgentRunContext) {
      mergedAgentConfig = mergeSdlcToolProfile(mergedAgentConfig, SDLC_AGENT_TOOL_PROFILE, {
        interactive: !isScheduledOrAutomationEvent(eventType),
      });
    }
    let hubSkills: ReturnType<typeof toRunSkill>[] = [];
    // A limited run gets no hub knowledge or skills: they are not on any list it was given.
    if (effectiveChannelId && !runToolLimit) {
      try {
        // Hub Knowledge membership (channelParticipant.userId) is keyed by the
        // workspace-scoped Spaces id, while resolved.userId is the canonical
        // Claw id — convert before the lookup or the filter matches nothing
        // and hub knowledge silently drops out of the run context. The hub
        // context carries the run's workspace, which disambiguates users
        // holding memberships in two Spaces workspaces.
        const hubWorkspaceRaw = sdlcAgentRunContext?.["workspaceId"];
        const hubWorkspaceId =
          typeof hubWorkspaceRaw === "string" && hubWorkspaceRaw.trim() ? hubWorkspaceRaw.trim() : undefined;
        const hubKnowledgeUserId = await spacesUserIdForClawUser(resolved.userId, hubWorkspaceId);
        const hub = await loadHubRunContext(effectiveChannelId, hubKnowledgeUserId, agent.orgId);
        hubSkills = hub.skills.map(toRunSkill);
        if (hub.text) mergedContext = mergedContext ? `${hub.text}\n\n${mergedContext}` : hub.text;
      } catch (err) {
        log.warn("[run] failed to load SDLC Hub Knowledge:", errMsg(err));
      }
    }
    const effectiveFastMode =
      explicitFastMode ??
      (await resolveFastMode(conversationId, agentSlug || "assistant", mergedAgentConfig));
    if (runToolLimit) {
      // Exactly the lists, never "everything" (an orchestrator's empty selection), never an open
      // palette, and no memory carried between conversations. claw narrows again (routes/run.ts).
      const granted = resolveAgentToolsConfig(mergedAgentConfig, agent.delegationTier);
      mergedAgentConfig = { ...mergedAgentConfig, tools: limitToolsConfig(granted, runToolLimit), memoryEnabled: false };
    }
    const requestedSubagentNames = parseToolsConfig(mergedAgentConfig)?.subagents ?? [];
    const customSubagents =
      requestedSubagentNames.length > 0
        ? await resolveCustomSubagentsForRun(prisma, requestedSubagentNames, agent.orgId)
        : [];

    // A2A delegation. Standard-tier callers list requested callee slugs under
    // tools.callableAgents and the resolver intersects them with approved
    // grants. Orchestrator-tier callers receive a lightweight list of enabled
    // global org agents + approved non-global grant targets; full specs are
    // hydrated by claw-auth at tool-call time.
    const toolsCfg = (mergedAgentConfig as { tools?: { callableAgents?: unknown } } | null | undefined)
      ?.tools;
    const requestedCalleeSlugs = Array.isArray(toolsCfg?.callableAgents)
      ? (toolsCfg!.callableAgents as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const runningUserIsAdmin = await isAgentAdmin(resolved.userId, agent.orgId);
    const grantedCallableAgents =
      agent.delegationTier === "orchestrator"
        ? await resolveOrchestratorCallableAgentsForRun(prisma, agent.id, agent.orgId, {
            runningUserId: resolved.userId,
            isAdmin: runningUserIsAdmin,
          })
        : requestedCalleeSlugs.length > 0
          ? await resolveCallableAgentsForRun(prisma, agent.id, requestedCalleeSlugs, agent.orgId, {
              runningUserId: resolved.userId,
              isAdmin: runningUserIsAdmin,
            })
          : [];
    // An orchestrator is offered every agent it may call: a limited run only those on its list.
    const callableAgents = (grantedCallableAgents as Array<{ slug: string }>).filter((callee) =>
      runToolLimitAllows(runToolLimit, "callableAgents", callee.slug),
    ) as typeof grantedCallableAgents;

    const requestedSessionId = (body as { sessionId?: unknown }).sessionId;
    const internalSessionId =
      isInternalRun &&
      typeof requestedSessionId === "string" &&
      /^[A-Za-z0-9_-]{1,128}$/.test(requestedSessionId)
        ? requestedSessionId
        : undefined;
    const sessionId = internalSessionId ?? randomUUID();
    const bodyIdempotencyKey =
      typeof requestedIdempotencyKey === "string" && requestedIdempotencyKey.trim().length > 0
        ? requestedIdempotencyKey.trim()
        : undefined;
    const idempotencyKey = isInternalRun ? (bodyIdempotencyKey ?? sessionId) : randomUUID();
    // The workspace the run is in, recorded once here: its token carries it (workspace-scoped access,
    // acl/policies) and its sandbox tools see that workspace's profiles. The dispatch's workspace
    // when it names one (an automation's, a queued run's); an agent's own run has only that.
    const dispatchedWorkspaceId = typeof body["workspaceId"] === "string" && body["workspaceId"].trim() ? body["workspaceId"].trim() : undefined;
    const runWorkspaceId = isAgentRunUser(resolved.userId)
      ? (dispatchedWorkspaceId ?? null)
      : await getWorkspaceIdForUser(resolved.userId, "start-run", dispatchedWorkspaceId).catch(() => null);
    const sessionToken = mintSessionToken({
      sessionId,
      userId: resolved.userId,
      ...(agentSlug ? { agentSlug } : {}),
      ...(agent.spacesAppId ? { spacesAppId: agent.spacesAppId } : {}),
      ...(runWorkspaceId ? { workspaceId: runWorkspaceId } : {}),
      orgId: agent.orgId,
      sessionConversationId: piSessionConversationId ?? conversationId,
      ttlSeconds: 6 * 60 * 60,
    });
    if (normalizedRecordingRefs.length > 0) {
      try {
        await redisService.getConnection().setex(
          `${RECORDING_REF_PREFIX}${sessionId}`,
          RECORDING_REF_TTL_SECONDS,
          signNote(`${RECORDING_REF_PREFIX}${sessionId}`, { userId: resolved.userId, refs: normalizedRecordingRefs }),
        );
      } catch (error) {
        log.error(`[run] Failed to bind recording references to session ${sessionId}:`, error);
        return { ok: false, status: 503, code: "recordings-not-kept", error: "Could not initialize recording transfer" };
      }
    }
    if (runToolLimit) {
      try {
        await markRunToolLimit(sessionId, runToolLimit);
      } catch (error) {
        // Without the note claw-auth's MCP gate would list the agent's whole palette: refuse.
        log.error(`[run] Failed to note the tool limit of run ${sessionId}; refusing it:`, error);
        return { ok: false, status: 503, code: "tool-limit-not-kept", error: "Could not limit the run's tools" };
      }
    }
    if (sdlcAgentRunContext) {
      try {
        await markSdlcRun(sessionId, String(sdlcAgentRunContext["channelId"]));
      } catch (error) {
        log.error(`[run] Failed to mark SDLC run ${sessionId}; the MCP gate will refuse its SDLC tools:`, error);
      }
    }
    const standardCallableAgents = callableAgents as Array<{ slug: string; spacesAppId?: string | null }>;
    const callableAgentsWithSession =
      agent.delegationTier === "orchestrator"
        ? callableAgents
        : standardCallableAgents.map((spec) => ({
            ...spec,
            sessionToken: mintSessionToken({
              sessionId,
              userId: resolved.userId,
              agentSlug: spec.slug,
              ...(spec.spacesAppId ? { spacesAppId: spec.spacesAppId } : {}),
              orgId: agent.orgId,
              callee: true,
              ttlSeconds: 6 * 60 * 60,
            }),
          }));

    let effectiveProviderConfigs = providerConfigs;
    let effectiveProviderOrder = providerOrder;
    let effectiveProvider = provider;
    if (!providerConfigs) {
      try {
        const resolvedProviders = await resolveAgentProviderConfigs(
          { id: agent.id, config: agent.config },
          // Only bulk machine traffic gets the automationProvider downgrade;
          // "spaces"/"chat"/"api" dispatches keep the agent's premium order.
          { headlessBulk: defaultTriggerSource === "automation" || defaultTriggerSource === "scheduled" },
        );
        effectiveProviderConfigs = resolvedProviders.providerConfigs;
        if (!providerOrder?.length) effectiveProviderOrder = resolvedProviders.providerOrder;
        // Primary provider — the pod keys its model off `provider` (defaults
        // to the platform Spaces model when unset), NOT providerOrder[0]. Same
        // wiring as the scheduled-jobs worker and the automation webhook;
        // without it, dispatches relying on server-side resolution run on the
        // platform default regardless of the agent's configured provider.
        if (!provider && resolvedProviders.parent) effectiveProvider = resolvedProviders.parent;
      } catch (provErr) {
        log.error(
          `[run] resolveAgentProviderConfigs failed for agent=${agentSlug || "assistant"}: ${provErr instanceof Error ? provErr.stack || provErr.message : String(provErr)}`,
        );
        return { ok: false, status: 502, code: "provider-config-failed", error: "provider config resolution failed" };
      }
    }

    // Apply the per-run provider/model pin. "spaces" rides claw's per-agent
    // modelSettings override (agent-model-settings.ts); other providers pin
    // their config's model. providerOrder is cleared so a quota fallback can't
    // silently swap providers mid-run.
    if (runOverride?.provider) {
      if (runOverride.provider === "spaces") {
        effectiveProvider = "spaces";
        if (runOverride.model?.trim()) {
          mergedAgentConfig = {
            ...mergedAgentConfig,
            modelSettings: {
              ...((mergedAgentConfig["modelSettings"] as Record<string, unknown> | undefined) ?? {}),
              model: runOverride.model.trim(),
            },
          };
        }
        effectiveProviderOrder = [];
      } else {
        // Pin the override provider only if we actually hold its credential.
        // litellm's cred is the AGENT's shared key (already in providerConfigs
        // for any user); personal providers are the user's own. Without the
        // cred, ignore the override and fall through to normal resolution
        // rather than forcing a provider claw can't serve (which would silently
        // drop to the platform default).
        // Resolve the agent's own configs when the request did not carry one for
        // this provider. Without this the pin is silently dropped and the run
        // lands on the platform default.
        let cfg = effectiveProviderConfigs?.[runOverride.provider];
        if (!cfg) {
          const fromAgent = await resolveAgentProviderConfigs({ id: agent.id, config: agent.config })
            .catch(() => null);
          const agentCfg = fromAgent?.providerConfigs?.[runOverride.provider];
          if (agentCfg) {
            effectiveProviderConfigs = { ...(effectiveProviderConfigs ?? {}), [runOverride.provider]: agentCfg };
            cfg = agentCfg;
          }
        }
        if (!cfg) {
          log.warn(
            `[run] provider override ${runOverride.provider} DROPPED — no credential resolved; ` +
            `run will use ${effectiveProvider ?? "the platform default"} agentSlug=${agentSlug}`,
          );
        }
        if (cfg) {
          effectiveProvider = runOverride.provider;
          if (runOverride.model?.trim()) {
            const nextConfigs = new Map(
              Object.entries(effectiveProviderConfigs ?? {}),
            );
            nextConfigs.set(runOverride.provider, {
              ...cfg,
              model: runOverride.model.trim(),
            });
            effectiveProviderConfigs = Object.fromEntries(nextConfigs);
          }
          effectiveProviderOrder = [];
        } else if (runOverride.provider === "litellm" && runOverride.model?.trim()) {
          // No agent litellm credential — the pick came off the platform
          // allowed-model list (litellm-models' claw fallback). Apply it as a
          // "spaces" pin so it still takes effect instead of silently no-oping.
          effectiveProvider = "spaces";
          mergedAgentConfig = {
            ...mergedAgentConfig,
            modelSettings: {
              ...((mergedAgentConfig["modelSettings"] as Record<string, unknown> | undefined) ?? {}),
              model: runOverride.model.trim(),
            },
          };
          effectiveProviderOrder = [];
        }
      }
    }

    // A transit run (lib/transit.ts) when the chat route passed the browser's key; the user's
    // approval is the browser's device signature, or else a delegation the user signed.
    const deviceSignature = input.browser?.deviceSignature;
    const signed = deviceSignature ? input.browser?.signed : undefined;
    // A /goal loop turn: the run the user approved in this conversation, if there is one. Its
    // reply goes to that run's browser key, which the data plane requires of a continuation.
    const approvedRun =
      !deviceSignature && input.goalTurn && conversationId
        ? (input.continuesRun ?? (await approvedRunIn(resolved.userId, conversationId)))
        : undefined;
    const continues = approvedRun && input.goalTurn ? { continues: approvedRun.runId, ...input.goalTurn } : undefined;
    const transitKey = approvedRun ? approvedRun.transitKey : input.browser?.transitKey;
    // A scheduled job's fire runs under the delegation its owner signed for it (the worker names it).
    const scheduledJobId =
      eventType === "scheduled_job" && typeof (body as { scheduledJobId?: unknown }).scheduledJobId === "string"
        ? (body as { scheduledJobId: string }).scheduledJobId
        : undefined;

    // The run starts at the data plane: claw gets its task, context and provider keys as
    // references only, and makes its model calls there (lib/data-plane.ts).
    // What this run may seal and open in xyne-claw-encryption: its own org, user, agent
    // and conversation, for as long as its session token; and the stored provider keys its
    // model calls (and its callees') may use, opened by the vault for the data plane.
    const callableConfigs = callableAgentsWithSession.map((spec) => (spec as { providerConfigs?: Record<string, ProviderConfig> }).providerConfigs);
    const tokenScope: RunTokenScope & { agentId: string } = {
      sessionId,
      ...runScopeOwner(agent, resolved.userId, conversationId),
      ttlSeconds: 6 * 60 * 60,
      creds: runCredentials(effectiveProviderConfigs, callableConfigs),
      automation: defaultTriggerSource === "automation" || defaultTriggerSource === "scheduled",
    };
    const encryptionScopeToken = runEncryptionScopeToken(tokenScope);
    let dataPlaneRun: DataPlaneRun;
    let sealedCallableAgents: unknown[];
    let claimAttachments: typeof attachments;
    try {
      // Uploads are converted here and kept at the data plane with the context files; claw
      // gets their names, and only images and videos as attachments (run-files.ts).
      const run = await runFiles(attachments, contextFiles ?? [], (m) => log.info(`[run] ${m}`), resolved.userId);
      claimAttachments = run.forClaw;
      dataPlaneRun = await prepareDataPlaneRun({
        files: run.files,
        sessionId,
        scopeToken: encryptionScopeToken,
        tokenScope,
        task: task.trim(),
        ...(signed && "task" in signed ? { signedTask: signed.task } : {}),
        ...(sealedTask ? { sealedTask } : {}),
        ...(input.makeTitle ? { makeTitle: true } : {}),
        ...(taskCommand ? { command: taskCommand } : {}),
        ...(input.replyToMessage ? { message: input.replyToMessage } : {}),
        context: mergedContext,
        providerConfigs: effectiveProviderConfigs,
        progress: progressTargetOf({ progressUrl, conversationId, agentSlug }),
        ...(transitKey ? { transit: { key: transitKey, userId: resolved.userId } } : {}),
        client: input.browser?.client,
        attached: attachedRefs(attachedContext),
        spacesHistory: SpacesHistoryRequest.safeParse((body as { spacesHistory?: unknown }).spacesHistory).data,
        // The user's approval: their browser's device signature; or, for a scheduled job's fire,
        // the delegation they signed for that job (the data plane checks its task, context and
        // conversation); or, for a run the agent owns, Spaces' note (lib/agent-owned-run.ts).
        // Without one, the data plane refuses the run.
        ...runApprovalFor(isAgentRunUser(resolved.userId) ? { ownRunNote: input.spacesAgent } : { deviceSignature, signed, scheduledJobId, continues }),
      });
      sealedCallableAgents = callableAgentsWithSession.map((spec, i) => {
        const configs = callableConfigs[i];
        return configs ? { ...spec, providerConfigs: handOutProviderConfigs(configs, tokenScope.creds) } : spec;
      });
    } catch (err) {
      log.error(`[run] data plane: could not start session=${sessionId}: ${errMsg(err)}`);
      const sealedRefusal = sealedTask ? sealedTaskRefusal(err) : undefined;
      if (sealedRefusal) return { ok: false, ...sealedRefusal };
      // No (valid) approval from the user's browser: say so, so the surface can ask for their passkey.
      if (/\/v1\/runs\/start 403: (device|signature|continues|spaces-agent)/.test(errMsg(err))) {
        return { ok: false, status: 403, error: RUN_APPROVAL_REQUIRED };
      }
      if (/\/v1\/runs\/start 403: (no-delegation|delegation-expired)/.test(errMsg(err))) {
        return { ok: false, status: 403, code: "job-approval-ended", error: JOB_APPROVAL_ENDED };
      }
      if (/\/v1\/runs\/start 403: own-run-note/.test(errMsg(err))) {
        return { ok: false, status: 403, code: "own-run-note", error: OWN_RUN_NOTE_REFUSED };
      }
      return { ok: false, status: 503, code: "data-plane-start-failed", error: "Could not start the run" };
    }
    // Rows hold the run's marker, never its text: a caller's rows get it before the run is
    // dispatched, and a run whose rows weren't written doesn't run.
    if (sealedTask || input.onTask) {
      try {
        if (!input.onTask) throw new Error("no rows to record the sealed task in");
        await input.onTask(dataPlaneRun.task.marker, dataPlaneRun.taskMeta.command);
      } catch (err) {
        log.error(`[run] task not recorded session=${sessionId}: ${errMsg(err)}`);
        await cancelDataPlaneRun(sessionId);
        return { ok: false, status: 500, code: "task-not-recorded", error: "Could not start the run" };
      }
    }

    const acceptHeader = input.wantsSse ? "text/event-stream" : "";
    const hasExternalCallback = Boolean(
      callbackUrl && !isInternalCallbackOrigin(callbackUrl),
    );
    const externalResultCallback: ExternalResultCallbackConfig | undefined =
      hasExternalCallback && callbackUrl
        ? {
            url: callbackUrl,
            ...(callbackSecret !== undefined
              ? { encryptedSecret: encryptSurfaceSecret(callbackSecret) }
              : {}),
          }
        : undefined;
    const injectedCallbackUrl =
      hasExternalCallback || (!callbackUrl && !acceptHeader.includes("text/event-stream"))
        ? `${CONFIG.internalUrl}/claw/api/v1/webhook/result`
        : undefined;
    const effectiveCallbackUrl = hasExternalCallback
      ? injectedCallbackUrl
      : (callbackUrl ?? injectedCallbackUrl);

    if (injectedCallbackUrl) {
      try {
        const bot = runBotRef(agent.id, body);
        const botUserId = (await getAgentBotAuth(bot.clawAgentId, bot.workspaceId))?.botUserId ?? "";
        const sessionContext: SessionContext = {
          mentionedUserId: botUserId,
          senderId: resolved.userId,
          // Never render the canonical id as a display name.
          senderName: resolved.userName || resolved.userEmail || resolved.userId,
          channelId: effectiveChannelId ?? "",
          channelName: effectiveChannelId ?? "",
          conversationId: conversationId ?? "",
          task: dataPlaneRun.task.marker,
          agentId: agent.id,
          agentOrgId: agent.orgId,
          agentSlug: agentSlug || "assistant",
          responseMode: "conversation",
          bot,
          spacesAppId: agent.spacesAppId ?? "",
          spacesAppUserId: botUserId,
          rootAgentSlug: agentSlug || "assistant",
          ...(traceId ? { traceId } : {}),
          ...(externalResultCallback ? { externalResultCallback } : {}),
          ...(defaultTriggerSource === "slack" && slackDelivery ? { slackDelivery } : {}),
        };
        const { setSession } = await import("../routes/webhook.js");
        await setSession(
          sessionId,
          sessionContext,
          externalResultCallback ? { skipConversationIndex: true } : undefined,
        );
      } catch (sessionErr) {
        log.warn(
          `[run] failed to store injected callback session context sessionId=${sessionId}:`,
          sessionErr instanceof Error ? sessionErr.message : sessionErr,
        );
      }
    }

    // Pipeline-mode trust gate (see forwardBody below). Honor a requested pipeline
    // mode ONLY when the agent's own stored config opted in — never from req.body
    // alone, so a caller with the S2S key can't force a mode the agent never
    // enabled. 'auto'/absent are pass-through (today's behavior).
    const requestedMode = (body as { mode?: "plan" | "auto" | "daily_brief" }).mode;
    const agentModeCfg = agent.agentConfig as Record<string, unknown> | undefined;
    const agentPlanModeOptIn = agentModeCfg?.["planMode"] === true;
    // Daily-brief is honored when EITHER the agent explicitly opted in
    // (config.dailyBriefMode — the dedicated-agent case) OR this agent is the org's
    // configured brief agent (Organization.dailyBriefAgentSlug, set at runtime via
    // the settings API; default "ask-ai"). The brief pipeline is read-only +
    // terminal emit_brief, so honoring it for the configured agent is safe and lets
    // the brief run on a shared agent without a dedicated seed.
    let agentDailyBriefOptIn = agentModeCfg?.["dailyBriefMode"] === true;
    if (!agentDailyBriefOptIn && requestedMode === "daily_brief") {
      // Lazy (only when a brief run is actually requested): the configured brief
      // agent is per-org (Organization.dailyBriefAgentSlug), falling back to the
      // deployment default — resolved by the single source of truth in dailyBrief.ts.
      agentDailyBriefOptIn = agentSlug === (await resolveBriefAgentSlug(agent.orgId));
    }
    const effectiveMode: "plan" | "auto" | "daily_brief" | undefined =
      requestedMode === "plan"
        ? agentPlanModeOptIn
          ? "plan"
          : "auto"
        : requestedMode === "daily_brief"
          ? agentDailyBriefOptIn
            ? "daily_brief"
            : "auto"
          : requestedMode;

    // Shared request body for both transports. SSE consumers (run-stream.ts)
    // pass progressUrl/callbackUrl too — claw ignores them in SSE mode since
    // the response stream IS the channel.
    // Caller-supplied skills, merged with the agent's attached ones.
    //
    // A skill's content becomes agent instructions, so only claw-auth's own callers
    // add them (the proactivity dispatcher inlines its operating contract rather than
    // depending on a per-org seeded row); a chat route must never copy one from the browser.
    const callerSkills =
      Array.isArray(bodySkills)
        ? bodySkills.filter(
            (sk): sk is { slug?: string; name: string; description?: string; content: string } =>
              !!sk && typeof sk.name === "string" && typeof sk.content === "string",
          )
        : [];
    const ownSlugs = new Set((agent.skills ?? []).map((sk) => sk.slug ?? sk.name));
    const agentSkills = [...(agent.skills ?? []), ...hubSkills.filter((sk) => !ownSlugs.has(sk.slug))];
    // Agent-attached skills win a slug collision — an org's own skill must not
    // be silently shadowed by a hub-linked or caller-supplied one.
    const takenSlugs = new Set(agentSkills.map((sk) => sk.slug ?? sk.name));
    const mergedSkills = [
      ...agentSkills,
      ...callerSkills.map((sk) => ({
        slug: sk.slug ?? sk.name,
        name: sk.name,
        description: sk.description ?? "",
        content: sk.content,
      })).filter((sk) => !takenSlugs.has(sk.slug)),
    ].filter((sk) => runToolLimitAllows(runToolLimit, "skills", sk.slug ?? sk.name));

    const toolUsageRank =
      agentSlug && wantsToolUsageRank(mergedAgentConfig["optimizations"], optimizations, agent.delegationTier)
        ? await toolUsageRankFor(agentSlug, agent.orgId)
        : [];
    const { toolUsageRank: _suppliedToolUsageRank, ...agentConfigWithoutRank } = mergedAgentConfig;
    mergedAgentConfig = toolUsageRank.length > 0 ? { ...agentConfigWithoutRank, toolUsageRank } : agentConfigWithoutRank;
    mergedAgentConfig = await withoutMissingPin(agent.orgId, mergedAgentConfig);
    // Sandbox tools see built-in profiles plus this workspace's own. Set last so a caller can't pick another.
    const { workspaceId: _suppliedWorkspaceId, spacesUserId: _suppliedSpacesUserId, ...agentConfigWithoutWorkspace } = mergedAgentConfig;
    const runSpacesUserId = runWorkspaceId
      ? await spacesUserIdForClawUser(resolved.userId, runWorkspaceId).catch(() => null)
      : null;
    mergedAgentConfig = runWorkspaceId
      ? { ...agentConfigWithoutWorkspace, workspaceId: runWorkspaceId, ...(runSpacesUserId ? { spacesUserId: runSpacesUserId } : {}) }
      : agentConfigWithoutWorkspace;

    const forwardBody = {
      sessionId,
      idempotencyKey,
      sessionToken,
      ...(encryptionScopeToken ? { encryptionScopeToken } : {}),
      userId: resolved.userId,
      userName: resolved.userName,
      userEmail: resolved.userEmail,
      // Markers (⟦ref:…⟧); the text stays at the data plane.
      task: dataPlaneRun.task.marker,
      context: dataPlaneRun.context?.marker ?? "",
      dataPlane: {
        runId: dataPlaneRun.runId,
        task: dataPlaneRun.taskMeta,
        ...(dataPlaneRun.context ? { context: { ref: dataPlaneRun.context.ref, facts: dataPlaneRun.context.facts } } : {}),
        ...(dataPlaneRun.platformCredentialRef ? { platformCredentialRef: dataPlaneRun.platformCredentialRef } : {}),
        ...(dataPlaneRun.classifierCredentialRef ? { classifierCredentialRef: dataPlaneRun.classifierCredentialRef } : {}),
      },
      conversationId,
      ...(piSessionConversationId ? { piSessionConversationId } : {}),
      ...(effectiveCallbackUrl ? { callbackUrl: effectiveCallbackUrl } : {}),
      ...(effectivePrompt ? { systemPrompt: effectivePrompt } : {}),
      ...(agent.modelId ? { modelId: agent.modelId } : {}),
      agentConfig: mergedAgentConfig,
      agentSlug,
      ...runMemoryFields(agentSlug, agent.orgId),
      channelId: effectiveChannelId,
      ...(projectId ? { projectId } : {}),
      ...(projectName ? { projectName } : {}),
      ...(eventType ? { eventType } : {}),
      ...(traceId ? { traceId } : {}),
      ...(effectiveProvider ? { provider: effectiveProvider } : {}),
      ...(effectiveProviderOrder?.length ? { providerOrder: effectiveProviderOrder } : {}),
      ...(subagentProviders ? { subagentProviders } : {}),
      subagentProviderMode: subagentProviderMode ?? resolveSubagentProviderMode(mergedAgentConfig),
      ...(dataPlaneRun.providerConfigs ? { providerConfigs: dataPlaneRun.providerConfigs } : {}),
      ...(cwd ? { cwd } : {}),
      ...(mergedSkills.length > 0 ? { skills: mergedSkills } : {}),
      ...(progressUrl ? { progressUrl } : {}),
      ...(claimAttachments?.length ? { attachments: claimAttachments } : {}),
      ...(normalizedRecordingRefs.length ? { recordingRefs: normalizedRecordingRefs } : {}),
      ...(dataPlaneRun.files?.length ? { savedFiles: dataPlaneRun.files } : {}),
      ...(ticketIds?.length ? { ticketIds } : {}),
      ...(canvasIds?.length ? { canvasIds } : {}),
      ...(callIds?.length ? { callIds } : {}),
      ...((body as { researchContext?: unknown }).researchContext
        ? { researchContext: (body as { researchContext?: unknown }).researchContext }
        : {}),
      ...(additionalInstructions ? { additionalInstructions } : {}),
      ...(customSubagents.length > 0 ? { customSubagents } : {}),
      ...(sealedCallableAgents.length > 0 ? { callableAgents: sealedCallableAgents } : {}),
      ...(agent.delegationTier === "orchestrator" ? { delegationMode: "orchestrator" } : {}),
      ...(isRegenerate ? { isRegenerate: true } : {}),
      ...(detached === true ? { detached: true } : {}),
      fastMode: effectiveFastMode,
      // /compact — every surface sends this, and dropping it here meant the
      // session was never actually compacted, only summarised.
      // From a Spaces message, the command is the one signed beside it.
      ...((body as { compactBeforeRun?: unknown }).compactBeforeRun === true || dataPlaneRun.taskMeta.command === "/compact" ? { compactBeforeRun: true } : {}),
      ...(resumedFromHandoff === true ? { resumedFromHandoff: true } : {}),
      ...(typeof optimizations === "string" && /^[a-z0-9_,+\-]{1,400}$/i.test(optimizations) ? { optimizations } : {}),
      // Plan/auto mode gate. This forwardBody is an explicit allowlist, so these
      // MUST be threaded here or claw never sees them and plan mode is inert.
      // 'plan' is set by the webhook mention dispatch (planMode agents, non-twin);
      // planContinuation marks the auto-mode Turn 2 after a plan is approved.
      // SECURITY: this proxy is the trust boundary. Only HONOR mode='plan' when the
      // AGENT actually opted in (agent.agentConfig.planMode), so a caller with the
      // S2S key can't force plan mode on an agent that never enabled it. 'auto' and
      // absent are pass-through (both mean today's behavior).
      ...(effectiveMode ? { mode: effectiveMode } : {}),
      ...((body as { planContinuation?: boolean }).planContinuation === true
        ? { planContinuation: true }
        : {}),
      ...(generateFollowUpSuggestions === true ? { generateFollowUpSuggestions: true } : {}),
      // Multi-agent direct chat hand-off note (lib/multi-agent-chat.ts). claw picks
      // `resume` or `fresh` once it knows whether the agent's session exists.
      // Explicit allowlist again: drop it here and an agent switch silently
      // answers with no memory of the other agents' turns.
      ...(sanitizeAgentHandoff((body as { agentHandoff?: unknown }).agentHandoff)
        ? { agentHandoff: sanitizeAgentHandoff((body as { agentHandoff?: unknown }).agentHandoff) }
        : {}),
      // /experiment epoch context (id/epoch/deadlineAt/focus) — set only by
      // dispatchExperimentEpoch (lib/experiment.ts) via this same S2S proxy.
      // Must be threaded through the allowlist or the runtime never injects the
      // experiment tools and the mode is silently inert.
      ...(isExperimentContext((body as { experiment?: unknown }).experiment)
        ? { experiment: (body as { experiment?: unknown }).experiment }
        : {}),
    };
    return {
      ok: true,
      prepared: {
        sessionId,
        sessionToken,
        forwardBody: forwardBody as unknown as Record<string, unknown>,
        body,
        detached: detached === true,
        acceptHeader,
        progressUrl,
        callbackUrl,
        effectiveCallbackUrl,
        conversationId,
        agentSlug,
        eventType,
        task: dataPlaneRun.task.marker,
        userId: resolved.userId,
        orgId: agent.orgId,
        effectiveFastMode,
        defaultTriggerSource,
        effectiveChannelId,
        projectId,
        projectName,
        externalResultCallback,
        sdlcAgentRunContext,
        workspaceId: runWorkspaceId ?? undefined,
        canvasConversationId: input.canvasConversationId,
        command: dataPlaneRun.taskMeta.command,
        startedByPerson: input.startedByPerson === true,
        runToolLimit,
      },
    };
  }
}

/**
 * What the user attached, as runs/start takes it: the channels, tickets and calls, each item's
 * kind, id and thread as the browser sent and signed them (the data plane leaves other kinds out
 * of the claim too, plane/attached.rs).
 */
function attachedRefs(items: unknown): AttachedRef[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((i: unknown) => {
    const item = i as { type?: unknown; id?: unknown; threadId?: unknown } | null;
    if (typeof item?.type !== "string" || !SCOPING_KINDS.has(item.type) || typeof item.id !== "string") return [];
    return [{ type: item.type, id: item.id, ...(typeof item.threadId === "string" ? { threadId: item.threadId } : {}) }];
  });
}

/** The attached kinds that scope a Spaces call. */
const SCOPING_KINDS = new Set(["channel", "ticket", "call"]);

/**
 * The user's approval runs/start gets: the browser's device signature (with the message and the
 * card click it names), a scheduled job's delegation, the approved run a /goal loop turn
 * continues, or Spaces' note for a run the agent owns.
 */
export function runApprovalFor(a: {
  deviceSignature?: string | undefined;
  signed?: RunSigned | undefined;
  scheduledJobId?: string | undefined;
  continues?: (GoalTurn & { continues: string }) | undefined;
  ownRunNote?: string | undefined;
}): { approval?: RunApproval } {
  if (a.deviceSignature) {
    const message = a.signed && "message" in a.signed ? a.signed : undefined;
    return {
      approval: {
        deviceSignature: a.deviceSignature,
        ...(message ? { message: message.message } : {}),
        // A card click: the data plane words the run from it (no task is sent).
        ...(message?.card ? { card: message.card } : {}),
        // Spaces' word for the message's agent: the data plane starts the run only for it.
        ...(message?.spacesAgent ? { spacesAgent: message.spacesAgent } : {}),
      },
    };
  }
  if (a.scheduledJobId) return { approval: { delegation: { job: a.scheduledJobId } } };
  if (a.continues) return { approval: a.continues };
  if (a.ownRunNote) return { approval: { spacesAgent: a.ownRunNote } };
  return {};
}

export async function startRun(input: StartRunInput): Promise<StartRunResult> {
  let prepared: PreparedRun | undefined;
  let started: StartRunResult;
  try {
    const preparation = await prepareRun(input);
    if (!preparation.ok) return preparation;
    prepared = preparation.prepared;
    started = await startPrepared(prepared);
  } catch (err) {
    log.error(`[run] Error starting the run session=${prepared?.sessionId ?? input.body["sessionId"] ?? "none"}:`, err);
    started = { ok: false, status: 502, code: "start-failed", error: "Failed to reach agent service" };
  }
  // Spaces' note has one live run at a time: this one would hold back its retry.
  if (!started.ok && prepared && isAgentRunUser(input.body["userId"] as string | undefined)) await cancelDataPlaneRun(prepared.sessionId);
  return started;
}

async function startPrepared(prepared: PreparedRun): Promise<StartRunResult> {
  // Before the run can call back: a desk canvas's row binds the canvas (acl/policies/runtime.ts canvasRun).
  if (!(await persistRunStart(prepared))) return { ok: false, status: 503, code: "run-not-recorded", error: "try again" };

  let dispatched: Awaited<ReturnType<typeof dispatchRun>>;
  try {
    dispatched = await dispatchRun(prepared.forwardBody);
  } catch (err) {
    await failRunStart(prepared, err);
    throw err;
  }
  if (!dispatched.success || !dispatched.sessionId) {
    const error = dispatched.error ?? "Failed to reach agent service";
    await failRunStart(prepared, error);
    return { ok: false, status: dispatched.status, code: "dispatch-refused", error };
  }
  if (!prepared.detached) await persistUserMessage(prepared);
  return {
    ok: true,
    sessionId: dispatched.sessionId,
    task: prepared.task,
    ...(dispatched.queued ? { queued: true } : {}),
    ...(typeof dispatched.queuePosition === "number" ? { queuePosition: dispatched.queuePosition } : {}),
  };
}
