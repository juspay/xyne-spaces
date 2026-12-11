import { sanitizeAgentHandoff } from "./multi-agent-chat.js";
import { AGENT_RUN_USER, isAgentRunUser } from "./agent-owned-run.js";
import { scopeReplyFormat } from "./reply-format-scope.js";
import { randomUUID } from "crypto";
import { isMessagingChannelKey, type MessagingChannelKey } from "../surfaces/messaging/plugin.js";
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
import { resolveBriefAgentSlug } from "../services/dailyBrief.js";
import { buildAgentCatalog } from "../services/agentCatalogService.js";
import {
  normalizeAttachedContext,
  buildAttachedContextPayload,
  type AttachedContextRef,
} from "../services/agentChatContextService.js";
import { storeForSession as storeAttachedContextForSession } from "../mcp/attached-context-injector.js";
import { storeRunScalars } from "../mcp/run-scalars.js";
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
  stripPlatformConfigKeys,
  isAgentInvocableBy,
  SDLC_AGENT_SLUG,
} from "xyne-claw-shared";
import { markSdlcRun, SDLC_AGENT_TOOL_PROFILE } from "./sdlc-run-tools.js";
import { getSessionByConv } from "./session-context.js";
import { mintSessionToken } from "./session-tokens.js";
import { runEncryptionScopeToken } from "./encryption-scope-token.js";
import type { BrowserRun } from "./transit.js";
import { runFiles } from "./run-files.js";
import { resolveProvidersForDispatch } from "./provider-resolution.js";
import { handOutProviderConfigs, prepareDataPlaneRun, progressTargetOf, runCredentials, type DataPlaneRun, type RunTokenScope } from "./data-plane.js";
import { resolveClawUserIdForSpacesIdentity, spacesUserIdForClawUser } from "./users-jit.js";
import {
  resolveAgentProviderConfigs,
  resolveSubagentProviderMode,
  type ProviderConfig,
} from "./agent-provider-config.js";
import { resolveFastMode } from "./fast-mode.js";
import { withAwakeningSendTool } from "../awakening/send-tool.js";
import { redisService } from "../redis.js";
import { getDmChannelForUserAndAgent, getWorkspaceIdForUser } from "./spaces-db.js";
import {
  isAllowedExternalCallbackUrl,
  isInternalCallbackOrigin,
  type ExternalResultCallbackConfig,
} from "../surfaces/external-api/delivery.js";
import { encryptSurfaceSecret } from "./surface-resolver.js";
import { isClawAdmin } from "../middleware/agent-acl.js";
import { isScheduledOrAutomationEvent } from "./run-bridge.js";
import { capabilitiesFor, isVerifiedActor } from "./run-actor.js";
import { conversationAccessError } from "./conversation-access.js";
import { dispatchRun } from "./dispatch-run.js";
import { toolUsageRankFor, wantsToolUsageRank } from "./tool-usage-rank.js";
import { createLogger } from "../logger.js";
import type { SessionContext } from "../routes/webhook.js";
import { getAgentBotAuth, type BotRef } from "./spaces-bot.js";

const log = createLogger("run");

/** start-run's error when the data plane refused the run for want of the user's approval. */
export const RUN_APPROVAL_REQUIRED = "approval-required";

export const RECORDING_MAX_BYTES = 1024 * 1024 * 1024;
const RECORDING_REF_TTL_SECONDS = 6 * 60 * 60;
export const RECORDING_REF_PREFIX = "run-recordings:";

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
    const reject = (why: string) => log.warn(`[recordings] skipping ref ${attachmentId || "<no-id>"} (${fileName || "<no-name>"}): ${why}`);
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

export type AgentRunTriggerSource = "spaces" | "scheduled" | "chat" | "api" | "automation" | "slack" | "heartbeat" | "reflex" | "proactivity" | MessagingChannelKey;

function triggerSourceForEventType(eventType: unknown, requested: unknown): AgentRunTriggerSource {
  if (requested === "slack") return "slack";
  if (isMessagingChannelKey(requested)) return requested;
  if (eventType === "automation") return "automation";
  if (eventType === "scheduled_job") return "scheduled";
  return "spaces";
}

// ── Resolve identity: gateway call → Xyne Spaces userId ──

async function resolveUserId(
  body: Record<string, unknown>,
): Promise<{ userId: string; userName: string; userEmail: string; orgId?: string } | { error: string }> {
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
    const clawUserId =
      (await resolveClawUserIdForSpacesIdentity(userId.trim()).catch(() => undefined)) ?? userId.trim();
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
      return { error: `Unknown gateway type: ${gatewayType}` };
    }
    if (!gateway.enabled) {
      return { error: `Gateway '${gatewayType}' is disabled` };
    }

    const identity = await prisma.gatewayIdentity.findFirst({
      where: { gatewayId: gateway.id, externalUserId: externalUserId.trim() },
      include: { user: true },
    });

    if (!identity) {
      return { error: `No linked Xyne Spaces account for ${gatewayType} user '${externalUserId}'` };
    }

    return {
      userId: identity.userId,
      userName: identity.user.name,
      userEmail: identity.user.email,
      ...(identity.user.orgId ? { orgId: identity.user.orgId } : {}),
    };
  }

  return { error: "Either userId or (gatewayType + externalUserId) is required" };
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

/**
 * The agent's bot for this run: the workspace the caller named, else the agent's
 * only one.
 *
 * `trusted` is the server-side workspace (StartRunInput.headerWorkspaceId) and
 * wins when present, because it was proved rather than asserted. A caller that
 * passes none keeps the body behaviour unchanged.
 */
function runBotRef(clawAgentId: string, body: unknown, trusted?: string | undefined): BotRef {
  const named = trusted ?? (body as { workspaceId?: unknown } | null)?.workspaceId;
  return { clawAgentId, workspaceId: typeof named === "string" && named.trim() ? named.trim() : null };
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
  | { error: string }
> {
  // Find by slug, or fall back to default agent. Include the skill's
  // sibling files (SkillFile rows) so directory-style skills get
  // materialized in the child workspace alongside SKILL.md.
  const includeSkills = { skills: { include: { skill: { include: { files: true } } } } };
  if (agentSlug && !orgId) {
    log.error(`[run] orgId is required for agentSlug lookup agentSlug=${agentSlug}`);
    return { error: `Agent '${agentSlug}' not found` };
  }
  if (!agentSlug && !orgId) {
    log.error("[run] orgId is required; refusing global default-agent lookup agentSlug=default orgId=none");
    return { error: "orgId is required" };
  }
  const agent = agentSlug
    ? await prisma.agent.findUnique({
        where: { orgId_slug: { orgId: orgId!, slug: agentSlug } },
        include: includeSkills,
      })
    : await prisma.agent.findFirst({ where: { orgId: orgId!, isDefault: true }, include: includeSkills });

  if (!agent) {
    return { error: agentSlug ? `Agent '${agentSlug}' not found` : "No default agent configured" };
  }
  if (!agent.enabled) {
    return { error: `Agent '${agent.slug}' is disabled` };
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
  authenticatedUserId?: string | undefined;
  headerOrgId?: string | undefined;
  /**
   * The workspace this run is scoped to, from TRUSTED SERVER-SIDE STATE only.
   *
   * It exists because the Spaces boundary refuses a body carrying identity, and
   * `workspaceId` is one of those fields — so a caller that has a workspace it
   * can prove (a signed event's `ws` claim, an ActiveGoal row) needs a way to
   * hand it over that is not the body. This is that way.
   *
   * MUST NOT be set from request-body or any other caller-supplied input. The
   * only writer is surfaces/spaces/dispatch.ts, from `subject.workspaceId`.
   * Every other caller leaves it undefined and keeps reading `body.workspaceId`
   * exactly as before.
   */
  headerWorkspaceId?: string | undefined;
  /**
   * Resolve this run's providers for a specific user, using the FULL
   * personal -> agent-order -> agent-level ladder (lib/provider-resolution.ts)
   * instead of the agent-only fallback below.
   *
   * It exists because a goal refire must not replay the credentials its first
   * turn resolved, and the agent-only fallback would silently drop the user's
   * personal provider and skip the OAuth bearer refresh.
   *
   * MUST NOT be set from request-body or any caller-supplied input. The only
   * writer is surfaces/spaces/dispatch.ts, from a RunSubject already proven to
   * be the actor itself, and only when that caller opts in. Every other caller
   * leaves it undefined and keeps the agent-only fallback byte-for-byte.
   */
  resolveProvidersForUserId?: string | undefined;
  /** Per-message speed override: the subject ladder resolves against the fast
   *  profile when "fast" (legacy run-stream passed this inline, :794-805).
   *  Absent = the resolver's own agent-config default, unchanged. */
  resolveProvidersSpeed?: "standard" | "fast" | undefined;
  /**
   * Who is starting this run, if anyone proved it.
   *
   * Deliberately `unknown`: the declared type must not be what decides, or a
   * cast at a call site would be enough to elevate. `isVerifiedActor` checks
   * object identity against the seal held in run-actor.ts, so a body, a Redis
   * record or a copied object can never pass. Absent or unverified means
   * LEAST_PRIVILEGE, never an error a caller can turn into permission.
   */
  actor?: unknown;
  resolveSpacesAuth?: ((userId: string) => Promise<SpacesAuthContext | undefined>) | undefined;
}

export type StartRunResult =
  | { ok: true; sessionId: string; queued?: boolean; queuePosition?: number }
  | { ok: false; status: number; code?: string; error: string };

export interface PreparedRun {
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
}

export type PrepareRunResult =
  | { ok: true; prepared: PreparedRun }
  | { ok: false; status: number; code?: string; error: string };

export async function persistRunStart(prepared: PreparedRun, rowSessionId?: string): Promise<void> {
  const sessionId = rowSessionId ?? prepared.sessionId;
  const {
    body,
    conversationId,
    agentSlug,
    userId,
    orgId,
    task,
    defaultTriggerSource,
    effectiveChannelId,
    projectId,
    projectName,
    externalResultCallback,
    effectiveFastMode,
    eventType,
  } = prepared;
  const persistedByCaller = (body as { __persistedByCaller?: boolean }).__persistedByCaller;
  const skipUserMessagePersist =
    (body as { __skipUserMessagePersist?: boolean }).__skipUserMessagePersist === true;
  if (conversationId && !persistedByCaller && !skipUserMessagePersist) {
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
  if (
    (conversationId || isScheduledOrAutomationEvent(eventType) || defaultTriggerSource === "api") &&
    !persistedByCaller
  ) {
    agentRunRepository
      .start({
        sessionId,
        userId,
        agentSlug: agentSlug || "assistant",
        orgId,
        triggerSource: defaultTriggerSource,
        task,
        ...(conversationId ? { conversationId } : {}),
        ...(effectiveChannelId ? { channelId: effectiveChannelId } : {}),
        ...(projectId ? { projectId } : {}),
        ...(projectName ? { projectName } : {}),
        ...(externalResultCallback ? { metadata: { externalResultCallback } } : {}),
        fastMode: effectiveFastMode,
      })
      .catch((e) => log.warn("[run] AgentRun.start failed:", e instanceof Error ? e.message : e));
    redisService
      .getConnection()
      .publish(
        "cc:events",
        JSON.stringify({ type: "agent_start", sessionId, agentSlug: agentSlug || "assistant" }),
      )
      .catch(() => {});
  }
}

async function persistDetachedRunStart(prepared: PreparedRun): Promise<void> {
  const detachedPersistedByCaller = (prepared.body as { __persistedByCaller?: boolean })
    .__persistedByCaller;
  if (detachedPersistedByCaller) return;
  await agentRunRepository
    .start({
      sessionId: prepared.sessionId,
      userId: prepared.userId,
      agentSlug: prepared.agentSlug || "assistant",
      orgId: prepared.orgId,
      triggerSource: prepared.defaultTriggerSource,
      task: prepared.task,
      ...(prepared.conversationId ? { conversationId: prepared.conversationId } : {}),
      ...(prepared.effectiveChannelId ? { channelId: prepared.effectiveChannelId } : {}),
      ...(prepared.projectId ? { projectId: prepared.projectId } : {}),
      ...(prepared.projectName ? { projectName: prepared.projectName } : {}),
      ...(prepared.externalResultCallback || prepared.sdlcAgentRunContext
        ? {
            metadata: {
              ...(prepared.externalResultCallback
                ? { externalResultCallback: prepared.externalResultCallback }
                : {}),
              ...(prepared.sdlcAgentRunContext ? { sdlcContext: prepared.sdlcAgentRunContext } : {}),
            },
          }
        : {}),
      fastMode: prepared.effectiveFastMode,
    })
    .catch((e) => log.warn("[run] AgentRun.start failed (detached):", e instanceof Error ? e.message : e));
  redisService
    .getConnection()
    .publish(
      "cc:events",
      JSON.stringify({ type: "agent_start", sessionId: prepared.sessionId, agentSlug: prepared.agentSlug || "assistant" }),
    )
    .catch(() => {});
}

/**
 * The conditions under which a run's conversation access is re-checked.
 *
 * Pure so the conditions can be tested without a dispatch. An automation or
 * scheduled event legitimately acts on a conversation its caller does not own,
 * which is why eventType excuses the check — and why eventType is an
 * allowlisted value per actor rather than anything a caller may name.
 */
export function shouldRunOwnershipBackstop(input: {
  authenticatedUserId: string | undefined;
  skipOwnershipBackstop: boolean;
  eventType: unknown;
  hasConversation: boolean;
}): boolean {
  return Boolean(
    input.authenticatedUserId &&
      !input.skipOwnershipBackstop &&
      !isScheduledOrAutomationEvent(input.eventType) &&
      input.hasConversation,
  );
}

/**
 * Does this run still have the provider it was started on?
 *
 * Pulled out as a predicate so the rule is testable on its own: reaching it
 * inside prepareRun needs agent resolution, identity resolution and the data
 * plane, none of which this question depends on.
 *
 * `subjectScoped` is the opt-in — only a caller that asked for subject-scoped
 * resolution is held to its stored intent. Every other caller keeps whatever
 * behaviour it had, including naming a provider it has no credential for.
 *
 * "spaces" is the keyless platform default and is never a substitution, so it
 * is exempt. A run that named nothing has no intent to betray.
 */
export function refuseLostProviderIntent(opts: {
  subjectScoped: boolean;
  intended: unknown;
  resolved: Record<string, unknown> | undefined;
}): { status: number; error: string } | undefined {
  if (!opts.subjectScoped) return undefined;
  const intended =
    typeof opts.intended === "string" && opts.intended.trim() ? opts.intended.trim() : undefined;
  if (!intended || intended === "spaces") return undefined;
  if (opts.resolved?.[intended]) return undefined;
  return {
    status: 409,
    error: `provider "${intended}" is no longer configured for this run`,
  };
}

export async function prepareRun(input: StartRunInput): Promise<PrepareRunResult> {
  const body = input.body;
  {
    const { task, context, conversationId, piSessionConversationId, agentSlug, callbackUrl, callbackSecret, channelId, deliverTo, projectId, projectName, cwd, eventType, triggerSource, slackDelivery, channelDelivery, traceId, provider, providerOrder, providerOverride, subagentProviders, subagentProviderMode, providerConfigs, progressUrl, attachments, recordingRefs, contextFiles, skills: bodySkills, attachedContext, ticketIds, canvasIds, callIds, idempotencyKey: requestedIdempotencyKey, isRegenerate, detached, fastMode, resumedFromHandoff, optimizations, generateFollowUpSuggestions } = body as {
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
      channelDelivery?: SessionContext["channelDelivery"];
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

    if (!task || typeof task !== "string" || task.trim().length === 0) {
      return { ok: false, status: 400, error: "task is required and must be a non-empty string" };
    }
    if (callbackUrl !== undefined && typeof callbackUrl !== "string") {
      return { ok: false, status: 400, error: "callbackUrl must be a string" };
    }
    const normalizedRecordingRefs = normalizeRecordingRefs(recordingRefs);
    if (normalizedRecordingRefs === null) {
      return { ok: false, status: 400, error: "recordingRefs must contain at most four valid video references, each no larger than 1 GB" };
    }
    if (callbackUrl && !isInternalCallbackOrigin(callbackUrl) && !isAllowedExternalCallbackUrl(callbackUrl)) {
      return { ok: false, status: 400, error: "callbackUrl is not an allowed target" };
    }
    if (progressUrl !== undefined && typeof progressUrl !== "string") {
      return { ok: false, status: 400, error: "progressUrl must be a string" };
    }
    if (progressUrl && !isInternalCallbackOrigin(progressUrl) && !isAllowedExternalCallbackUrl(progressUrl)) {
      return { ok: false, status: 400, error: "progressUrl is not an allowed target" };
    }
    if (callbackSecret !== undefined && (typeof callbackSecret !== "string" || callbackSecret.length > 256)) {
      return { ok: false, status: 400, error: "callbackSecret must be a string of at most 256 characters" };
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
        return { ok: false, status: 403, error: "Body userId does not match authenticated session" };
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
      return { ok: false, status: 403, error: "an agent-owned run can only be started by claw-auth" };
    }
    const resolved = await resolveUserId(identityBody);
    if ("error" in resolved) {
      return { ok: false, status: 400, error: resolved.error };
    }

    const headerOrgId = input.headerOrgId;
    // The agent's own run: its org is the agent's, which claw-auth put in the body.
    const agentOrgId = agentOwned && typeof body["orgId"] === "string" ? body["orgId"] : undefined;
    const runtimeOrgId = headerOrgId ?? agentOrgId ?? resolved.orgId;
    if (agentSlug && !runtimeOrgId) {
      log.error(
        `[run] orgId is required for agentSlug lookup agentSlug=${agentSlug} userId=${resolved.userId}`,
      );
      return { ok: false, status: 400, error: "orgId is required" };
    }

    // Resolve agent (only if explicitly requested). Org comes from auth/user DB,
    // never from request body.
    const agent = await resolveAgent(agentSlug, runtimeOrgId);
    if ("error" in agent) {
      return { ok: false, status: 400, error: agent.error };
    }

    // Invocation whitelist — the universal chokepoint for CLI / service-token /
    // external-API runs (they all enter here). Enforced on the RESOLVED caller
    // (resolved.userId), in addition to any service-token scope gate. Refused
    // like a disabled agent so every surface behaves consistently.
    // A run the agent owns has no caller to check: what starts it is gated where it comes from
    // (Spaces automations: an admin-approved workflow).
    if (!isAgentRunUser(resolved.userId) && !isAgentInvocableBy(agent.config as Record<string, unknown> | null, resolved.userId)) {
      log.warn(`[run] invocation denied (not whitelisted) agentSlug=${agentSlug} userId=${resolved.userId}`);
      return { ok: false, status: 403, error: `agent "${agentSlug}" is restricted — you don't have access to it` };
    }

    // Capabilities come from the actor, derived HERE rather than passed in, and
    // only from one this module can prove it sealed. `capabilitiesFor` checks
    // again independently — two checks, so a mistake in either is not permission.
    const verifiedActor = isVerifiedActor(input.actor) ? input.actor : undefined;
    const capabilities = capabilitiesFor(verifiedActor);

    // Conversation-ownership backstop. Claw sessions are keyed by conversationId
    // (not userId), so a caller supplying someone else's conversationId would
    // attach to that thread's shared session. userId is pinned above; this stops
    // the cross-user hijack. Non-existent and new conversations pass.
    //
    // Gated on a verified actor on purpose. Callers not yet migrated keep exactly
    // the behaviour they have today — this commit changes what a Spaces actor
    // gets, not what the other surfaces do.
    if (
      verifiedActor &&
      shouldRunOwnershipBackstop({
        authenticatedUserId,
        skipOwnershipBackstop: capabilities.skipOwnershipBackstop,
        eventType,
        hasConversation: Boolean(conversationId || piSessionConversationId),
      })
    ) {
      // conversation participants match on the workspace-scoped Spaces id, so
      // translate the canonical userId back before asking.
      const spacesCheckId = await spacesUserIdForClawUser(resolved.userId).catch(() => resolved.userId);
      // Fail closed: this caller NAMED a conversation, so proceeding without an
      // answer from its ACL owner would be a guess. A brand-new conversation is
      // answered "absent" by Spaces and still passes, so a first turn is
      // unaffected — it is only an unreachable Spaces that now refuses
      // (T-01: "the Spaces thread-access check fails closed when Spaces is
      // unreachable").
      const accessError = await conversationAccessError(
        spacesCheckId,
        [conversationId, piSessionConversationId],
        { failClosed: true },
      );
      if (accessError) {
        log.warn(
          `[run] conversation access denied actor=${verifiedActor.kind} userId=${spacesCheckId} conversationId=${conversationId ?? piSessionConversationId ?? ""}`,
        );
        return { ok: false, status: 403, error: accessError };
      }
    }

    // Per-run provider/model pin. Validate up-front (clean 400) — once the SSE
    // stream opens we can only fail mid-stream. Mirrors the agent-chat route.
    const OVERRIDABLE = new Set(["spaces", "copilot", "claude", "codex", "litellm"]);
    const runOverride =
      providerOverride?.provider && OVERRIDABLE.has(providerOverride.provider) ? providerOverride : undefined;
    if (providerOverride?.provider && !runOverride) {
      return { ok: false, status: 400, error: `Unknown provider override "${providerOverride.provider}"` };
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
    let resolvedAttachedContext:
      | { contextFiles: Array<{ path: string; content: string }>; promptPrefix?: string }
      | undefined;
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
      // Try to get Spaces auth from request cookies
      const spacesAuth = (await input.resolveSpacesAuth?.(resolved.userId)) ?? undefined;
      if (spacesAuth) {
        try {
          resolvedAttachedContext = await buildAttachedContextPayload(normalizedAttached, spacesAuth, {
            userId: resolved.userId,
            ...(attachedThreadConversationId ? { threadConversationId: attachedThreadConversationId } : {}),
            ...(attachedCanvasViewAccessId ? { canvasViewAccessId: attachedCanvasViewAccessId } : {}),
          });
          log.info(
            `[run] Resolved ${normalizedAttached.length} attached item(s)${attachedThreadConversationId ? " + thread" : ""}${attachedCanvasViewAccessId ? " + canvas" : ""} to ${resolvedAttachedContext.contextFiles.length} context files`,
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

    // Forward to xyne-claw (returns sessionId immediately)
    // Include resolved attached context (contextFiles + promptPrefix) if available
    const mergedContextFiles = [...(contextFiles ?? []), ...(resolvedAttachedContext?.contextFiles ?? [])];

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
      scopeReplyFormat(
        storedAgentConfig,
        (body as { agentConfig?: Record<string, unknown> }).agentConfig,
        channelDelivery !== undefined,
      ),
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
      // Trusted server-side workspace first, then the body, exactly as before.
      const namedWorkspaceId = input.headerWorkspaceId ?? (body as { workspaceId?: unknown }).workspaceId;
      const hubWorkspaceHint =
        typeof namedWorkspaceId === "string" && namedWorkspaceId.trim() ? namedWorkspaceId.trim() : undefined;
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
    if (effectiveChannelId) {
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
    const runningUserIsAdmin = await isClawAdmin(resolved.userId);
    const callableAgents =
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
    const sessionToken = mintSessionToken({
      sessionId,
      userId: resolved.userId,
      ...(agentSlug ? { agentSlug } : {}),
      ...(agent.spacesAppId ? { spacesAppId: agent.spacesAppId } : {}),
      ttlSeconds: 6 * 60 * 60,
    });
    if (normalizedRecordingRefs.length > 0) {
      try {
        await redisService.getConnection().setex(
          `${RECORDING_REF_PREFIX}${sessionId}`,
          RECORDING_REF_TTL_SECONDS,
          JSON.stringify({ userId: resolved.userId, refs: normalizedRecordingRefs }),
        );
      } catch (error) {
        log.error(`[run] Failed to bind recording references to session ${sessionId}:`, error);
        return { ok: false, status: 503, error: "Could not initialize recording transfer" };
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
              ttlSeconds: 6 * 60 * 60,
            }),
          }));

    let effectiveProviderConfigs = providerConfigs;
    let effectiveProviderOrder = providerOrder;
    let effectiveProvider = provider;
    if (!providerConfigs) {
      try {
          // A caller that proved whose run this is gets the full ladder; every
          // other caller keeps the agent-only fallback exactly as before.
          // A caller that proved whose run this is gets the FULL ladder
          // (personal -> agent order -> agent level, with the OAuth bearer
          // refresh); every other caller keeps the agent-only fallback exactly
          // as before. The two resolvers name their fields differently, so the
          // ladder result is mapped onto the fallback's shape here.
          const resolvedProviders = input.resolveProvidersForUserId
            ? await resolveProvidersForDispatch({
                targetUserId: input.resolveProvidersForUserId,
                agent: { id: agent.id, orgId: agent.orgId, slug: agentSlug || "assistant" },
                agentRow: { id: agent.id, config: agent.config },
                ...(conversationId ? { conversationId } : {}),
                ...(input.resolveProvidersSpeed ? { speed: input.resolveProvidersSpeed } : {}),
              }).then((r) => ({
                providerConfigs: r.providerConfigs,
                providerOrder: r.runtimeProviderOrder,
                parent: r.resolvedParentProvider,
              }))
            : await resolveAgentProviderConfigs(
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
        return { ok: false, status: 502, error: "provider config resolution failed" };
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
        // lands on the platform default — /eval saw all four arms report
        // "spaces" while each claimed a different pin.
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

    // PROVIDER INTENT, checked against the configuration this run will actually
    // use. The caller may have asked the same question before dispatching, but
    // that answer came from a separate resolution: a credential revoked in
    // between, or the providerOverride block above rewriting the set, would both
    // leave the run on a provider nobody chose. This is the last point at which
    // effectiveProviderConfigs can still change, so it is where the answer binds.
    //
    // Scoped to callers that opted into subject-scoped resolution — today only
    // the goal refire. Every other caller is untouched: a dispatch that names a
    // provider it has no credential for keeps whatever behaviour it had.
    const lostIntent = refuseLostProviderIntent({
      subjectScoped: Boolean(input.resolveProvidersForUserId),
      intended: provider,
      resolved: effectiveProviderConfigs,
    });
    if (lostIntent) {
      log.warn(`[run] refusing for ${resolved.userId}: ${lostIntent.error}; not substituting`);
      return { ok: false, ...lostIntent };
    }

    // A transit run (lib/transit.ts) when the chat route passed the browser's key; the user's
    // approval is the browser's device signature, or else a delegation the user signed.
    const transitKey = input.browser?.transitKey;
    const deviceSignature = input.browser?.deviceSignature;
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
    const tokenScope: RunTokenScope = {
      sessionId,
      orgId: agent.orgId,
      userId: resolved.userId,
      agentId: agent.id,
      ...(conversationId ? { conversationId } : {}),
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
      const run = await runFiles(attachments, mergedContextFiles, (m) => log.info(`[run] ${m}`));
      claimAttachments = run.forClaw;
      dataPlaneRun = await prepareDataPlaneRun({
        files: run.files,
        sessionId,
        scopeToken: encryptionScopeToken,
        tokenScope,
        task: task.trim(),
        context: mergedContext,
        providerConfigs: effectiveProviderConfigs,
        progress: progressTargetOf({ progressUrl, conversationId, agentSlug }),
        ...(transitKey ? { transit: { key: transitKey, userId: resolved.userId } } : {}),
        // The user's approval: their browser's device signature; or, for a scheduled job's fire,
        // the delegation they signed for that job (the data plane checks its task, context and
        // conversation). A run the agent owns needs none (lib/agent-owned-run.ts). Without
        // either, the data plane refuses the run.
        ...(isAgentRunUser(resolved.userId)
          ? {}
          : deviceSignature
            ? { approval: { deviceSignature } }
            : scheduledJobId
              ? { approval: { delegation: { job: scheduledJobId } } }
              : {}),
      });
      sealedCallableAgents = callableAgentsWithSession.map((spec, i) => {
        const configs = callableConfigs[i];
        return configs ? { ...spec, providerConfigs: handOutProviderConfigs(configs, tokenScope.creds) } : spec;
      });
    } catch (err) {
      log.error(`[run] data plane: could not start session=${sessionId}: ${errMsg(err)}`);
      // No (valid) approval from the user's browser: say so, so the surface can ask for their passkey.
      if (/\/v1\/runs\/start 403: (device|signature)/.test(errMsg(err))) {
        return { ok: false, status: 403, error: RUN_APPROVAL_REQUIRED };
      }
      return { ok: false, status: 503, error: "Could not start the run" };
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

    // Only claw-auth's own callers start runs, so the awakening dispatcher may
    // declare a run unattended (the block governs its write policy and live injection).
    const awakeningBlock =
      (body as { awakening?: unknown }).awakening &&
      typeof (body as { awakening?: unknown }).awakening === "object"
        ? ((body as { awakening?: Record<string, unknown> }).awakening as Record<string, unknown>)
        : undefined;

    // An AWAKENED run (heartbeat / reflex) must have its SessionContext in place
    // BEFORE claw is dispatched: claw lists its MCP tools within milliseconds of
    // the POST returning, and that listing reads the context to decide app-mode
    // vs user-mode and to grant the bot-identity send tool. Writing the context
    // after the dispatch resolves is a race the run usually loses — the agent
    // then comes up with no way to speak at all.
    //
    // `awakening` is only honoured from an S2S caller (see awakeningBlock), so
    // this cannot be used to self-declare an unattended run from a browser.
    if (awakeningBlock) {
      try {
        const bot = runBotRef(agent.id, body, input.headerWorkspaceId);
        const botUserId = (await getAgentBotAuth(bot.clawAgentId, bot.workspaceId))?.botUserId ?? "";
        const kind = String((awakeningBlock as Record<string, unknown>)["kind"] ?? "");
        const { setSession } = await import("../routes/webhook.js");
        await setSession(sessionId, {
          mentionedUserId: botUserId,
          senderId: botUserId,
          senderName: agentSlug || "assistant",
          channelId: "",
          channelName: "",
          conversationId: conversationId ?? "",
          task: task.trim(),
          agentId: agent.id,
          agentOrgId: agent.orgId,
          agentSlug: agentSlug || "assistant",
          responseMode: "conversation",
          // Read by routes/mcp.ts: app-mode Spaces tools + the send tool.
          triggerSource: kind === "reflex" ? "reflex" : "heartbeat",
          isAutomation: true,
          // The agent posts through tools, choosing thread and wording itself;
          // its final answer is an operator log line, not a channel message.
          suppressThreadReply: true,
          bot,
          spacesAppId: agent.spacesAppId ?? "",
          spacesAppUserId: botUserId,
          ...(traceId ? { traceId } : {}),
        });
      } catch (sessionErr) {
        log.warn(
          `[run] failed to store awakening session context sessionId=${sessionId}:`,
          sessionErr instanceof Error ? sessionErr.message : sessionErr,
        );
      }
    }

    // Grant the bot-identity send tool for THIS run only. claw re-applies the
    // agent's tools allowlist against the config forwarded here
    // (applyAgentToolFilter in xyne-claw/src/routes/run.ts), so listing the
    // tool at the claw-auth MCP boundary is not enough on its own — claw would
    // strip it right back out of the palette. `apps-send-message` is never in
    // the picker, so a strict allowlist always excludes it, and an awakened run
    // has no thread its final answer is posted into: without this the agent
    // decides to reply, finds no tool, and says nothing.
    //
    // Mirrors withSurfaceDefaultToolsConfig in routes/mcp.ts; both are per-run
    // and leave the stored agent config untouched. The write POLICY
    // (observe / reply / act, plus shadow) still governs whether a call is
    // permitted — see awakening/write-policy.ts, enforced at /mcp/call.
    if (awakeningBlock) {
      mergedAgentConfig = withAwakeningSendTool(mergedAgentConfig);
    }

    // Same two-gate rule for the WhatsApp notify tool (routes/mcp.ts lists and
    // gates it; claw would strip it from a stored selection that lacks it —
    // and a virtual server's tool survives claw's gate only as a direct pick).
    // An agent with no selection gets an empty one in claw unless it is an
    // orchestrator, which is unrestricted: inventing a selection there would
    // restrict it to this one tool, so it is left alone.
    const storedTools = mergedAgentConfig["tools"];
    const selection =
      storedTools && typeof storedTools === "object" && !Array.isArray(storedTools)
        ? (storedTools as Record<string, unknown>)
        : agent.delegationTier === "orchestrator"
          ? null
          : {};
    if (selection) {
      const { canNotifyOnWhatsApp } = await import("../routes/mcp.js");
      const { NOTIFY_TOOL_NAME } = await import("../surfaces/messaging/agent-tools.js");
      if (await canNotifyOnWhatsApp(resolved.userId, { channelDelivery, agentOrgId: agent.orgId })) {
        const tools = selection;
        const direct = Array.isArray(tools["direct"]) ? tools["direct"].filter((v): v is string => typeof v === "string") : [];
        if (!direct.includes(NOTIFY_TOOL_NAME)) {
          mergedAgentConfig = { ...mergedAgentConfig, tools: { ...tools, direct: [...direct, NOTIFY_TOOL_NAME] } };
        }
      }
    }

    if (injectedCallbackUrl) {
      try {
        const bot = runBotRef(agent.id, body, input.headerWorkspaceId);
        const botUserId = (await getAgentBotAuth(bot.clawAgentId, bot.workspaceId))?.botUserId ?? "";
        const sessionContext: SessionContext = {
          mentionedUserId: botUserId,
          senderId: resolved.userId,
          // Never render the canonical id as a display name.
          senderName: resolved.userName || resolved.userEmail || resolved.userId,
          channelId: effectiveChannelId ?? "",
          channelName: effectiveChannelId ?? "",
          conversationId: conversationId ?? "",
          task: task.trim(),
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
          ...(isMessagingChannelKey(defaultTriggerSource) && channelDelivery ? { channelDelivery } : {}),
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

    // Persist attached items for the lifetime of this session so the MCP /call
    // boundary can default-fill missing channelId/conversationId on spaces-*
    // tool calls (see mcp/attached-context-injector.ts). Fire-and-forget — the
    // run still works without it; only auto-scoping is degraded.
    if (normalizedAttached.length > 0) {
      storeAttachedContextForSession(sessionId, normalizedAttached).catch(() => {});
    }

    // Run scalars: the Spaces proxy passes what the user has OPEN via agentConfig — the
    // dashboard being edited. Stored
    // per-session so the MCP /call boundary can force-inject them into that server's tool
    // calls, rather than trusting the model to carry an id across a compaction.
    // Fire-and-forget.
    {
      const ac = mergedAgentConfig as Record<string, unknown>;
      const scalar = (k: string): string | undefined =>
        typeof ac[k] === "string" && ac[k] ? (ac[k] as string) : undefined;
      const pick = (k: string, v: string | undefined): Record<string, string> =>
        v ? { [k]: v } : {};
      const scalars = {
        ...pick("dataSourceId", scalar("SPACES_DATA_SOURCE_ID")),
        ...pick("draftId", scalar("SPACES_DASHBOARD_DRAFT_ID")),
        ...pick("focusedComponentId", scalar("SPACES_FOCUSED_COMPONENT_ID")),
      };
      if (Object.keys(scalars).length > 0) {
        storeRunScalars(sessionId, scalars).catch(() => {});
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
    // add them (the awakening dispatcher inlines its operating contract rather than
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
    ];

    const toolUsageRank =
      agentSlug && wantsToolUsageRank(mergedAgentConfig["optimizations"], optimizations, agent.delegationTier)
        ? await toolUsageRankFor(agentSlug, agent.orgId)
        : [];
    const { toolUsageRank: _suppliedToolUsageRank, ...agentConfigWithoutRank } = mergedAgentConfig;
    mergedAgentConfig = toolUsageRank.length > 0 ? { ...agentConfigWithoutRank, toolUsageRank } : agentConfigWithoutRank;
    // Sandbox tools see built-in profiles plus this workspace's own. Set last so a caller can't pick another.
    const { workspaceId: _suppliedWorkspaceId, spacesUserId: _suppliedSpacesUserId, ...agentConfigWithoutWorkspace } = mergedAgentConfig;
    const runWorkspaceId = await getWorkspaceIdForUser(resolved.userId, "start-run").catch(() => null);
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
      ...(awakeningBlock ? { awakening: awakeningBlock } : {}),
      ...(progressUrl ? { progressUrl } : {}),
      ...(claimAttachments?.length ? { attachments: claimAttachments } : {}),
      ...(normalizedRecordingRefs.length ? { recordingRefs: normalizedRecordingRefs } : {}),
      ...(dataPlaneRun.files?.length ? { savedFiles: dataPlaneRun.files } : {}),
      ...(attachedContext?.length ? { attachedContext } : {}),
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
      ...((body as { compactBeforeRun?: unknown }).compactBeforeRun === true ? { compactBeforeRun: true } : {}),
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
        task: task.trim(),
        userId: resolved.userId,
        orgId: agent.orgId,
        effectiveFastMode,
        defaultTriggerSource,
        effectiveChannelId,
        projectId,
        projectName,
        externalResultCallback,
        sdlcAgentRunContext,
      },
    };
  }
}

export async function startRun(input: StartRunInput): Promise<StartRunResult> {
  try {
    const preparation = await prepareRun(input);
    if (!preparation.ok) return preparation;
    const prepared = preparation.prepared;

    const dispatched = await dispatchRun(prepared.forwardBody, {
      onEnqueued: async () => {
        if (prepared.detached) await persistDetachedRunStart(prepared);
        else await persistRunStart(prepared);
      },
    });

    if (!dispatched.success || !dispatched.sessionId) {
      return {
        ok: false,
        status: dispatched.status,
        error: dispatched.error ?? "Failed to reach agent service",
      };
    }
    return {
      ok: true,
      sessionId: dispatched.sessionId,
      ...(dispatched.queued ? { queued: true } : {}),
      ...(typeof dispatched.queuePosition === "number" ? { queuePosition: dispatched.queuePosition } : {}),
    };
  } catch (err) {
    log.error("[run] Error forwarding to xyne-claw:", err);
    return { ok: false, status: 502, error: "Failed to reach agent service" };
  }
}
