import type { Prisma } from "@prisma/client";
import { SDLC_TOOL_NAMES } from "xyne-claw-shared";
import { CONFIG } from "../config.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { errMsg } from "./errors.js";
import { resolveSpacesAccess, type SpacesAccess } from "../surfaces/spaces/user-auth.js";
import { spacesUserIdForClawUser } from "./users-jit.js";
import { SpacesApiError, spacesFetch } from "xyne-claw-shared/mcp/xyne-spaces-client";
import { agentRequestRepository } from "../repositories/index.js";
import { writeAuditLog } from "./audit.js";
import { serviceAuthHeaders, serviceSigningConfigured } from "./service-assertion.js";
import { isEncryptedBlob, type CanvasStoredContent } from "@xyne/shared/crypto/canvasBlob";
import { clawLaneHeaders, decryptCanvasBlob, openLaneField, openSealedCanvasContent } from "../services/canvasContent.js";

const log = createLogger("sdlc-repository-context");

export interface SdlcRepositoryContext {
  repoId: string;
  name: string;
  url: string;
  baseBranch: string;
  agentContext: Record<string, unknown>;
}

export interface ResearchRepositoryContext {
  type?: unknown;
  id?: unknown;
}

export type SdlcSpacesAccess = SpacesAccess;

export type SdlcRepositoryResolution =
  | { ok: true; repository?: SdlcRepositoryContext }
  | { ok: false; status: number; error: string };

export async function resolveSdlcRepositoryForUser(
  userId: string,
  researchContext: ResearchRepositoryContext | null | undefined,
  conversationId: string,
  workspaceId?: string,
  access: SdlcSpacesAccess = {},
): Promise<SdlcRepositoryResolution> {
  if (researchContext?.type !== "repository" || typeof researchContext.id !== "string" || !researchContext.id.trim()) {
    return { ok: true };
  }

  const auth = await resolveSpacesAccess(userId, workspaceId, access, "agent-chat");
  if (!auth) {
    return { ok: false, status: 401, error: "Spaces credentials are required to resolve the SDLC repository" };
  }

  try {
    const response = await spacesFetch(
      `/api/sdlc/repositories/${encodeURIComponent(researchContext.id.trim())}/context?conversationId=${encodeURIComponent(conversationId)}`,
      undefined,
      auth,
    ) as {
      success?: boolean;
      context?: {
        repoId?: string;
        name?: string;
        url?: string;
        baseBranch?: string;
        agentContext?: Record<string, unknown>;
      };
    };
    const context = response.context;
    if (
      !response.success ||
      !context?.repoId ||
      !context.name ||
      !context.url ||
      !context.baseBranch ||
      !context.agentContext
    ) {
      return { ok: false, status: 502, error: "Spaces returned an invalid SDLC repository context" };
    }
    return {
      ok: true,
      repository: {
        repoId: context.repoId,
        name: context.name,
        url: context.url,
        baseBranch: context.baseBranch,
        agentContext: context.agentContext,
      },
    };
  } catch (error) {
    const message = errMsg(error);
    const status = Number(message.match(/Spaces API (\d{3})/)?.[1] ?? 503);
    return {
      ok: false,
      status: status === 401 || status === 403 || status === 404 ? status : 503,
      error: status === 403
        ? "You are not a member of this SDLC Hub"
        : status === 404
          ? "SDLC repository not found"
          : "Unable to resolve the SDLC repository",
    };
  }
}

export async function resolveSdlcHubContextForUser(
  userId: string,
  channelId: string | undefined,
  conversationId: string | undefined,
  workspaceId?: string,
  threadConversationId?: string,
  onFailure?: (reason: string) => void,
  access: SdlcSpacesAccess = {},
): Promise<Record<string, unknown> | undefined> {
  if (!channelId || !conversationId) return undefined;
  const auth = await resolveSpacesAccess(userId, workspaceId, access, "agent-chat");
  if (!auth) return undefined;
  try {
    const response = (await spacesFetch(
      `/api/sdlc/channels/${encodeURIComponent(channelId)}/context?conversationId=${encodeURIComponent(conversationId)}${
        threadConversationId ? `&threadConversationId=${encodeURIComponent(threadConversationId)}` : ""
      }`,
      // Runs at the start of every channel run, which the 30 s default would stall.
      { signal: AbortSignal.timeout(5_000) },
      auth,
    )) as { context?: Record<string, unknown> | null };
    return response.context ?? undefined;
  } catch (err) {
    const reason = errMsg(err);
    log.warn("[sdlc-hub-context] failed", {
      channelId: channelId.replace(/[\r\n]/g, ""),
      conversationId: conversationId.replace(/[\r\n]/g, ""),
      status: reason.match(/Spaces API (\d{3})/)?.[1] ?? (err instanceof Error ? err.name : "unknown"),
    });
    onFailure?.(reason);
    return undefined;
  }
}

/** claw-auth calling Spaces' internal SDLC routes as itself (a signed service assertion per request). */
function spacesServiceAuth(): { serviceSigner: (method: string, path: string) => Record<string, string>; baseUrl: string } | undefined {
  if (!serviceSigningConfigured()) return undefined;
  return { serviceSigner: (method, path) => serviceAuthHeaders("xyne-spaces", method, path), baseUrl: CONFIG.spacesInternalUrl };
}

/** Document: legacy markdown, or a content blob of a keyed canvas (live: as JSON, sealed to claw-auth's lane). */
interface HubKnowledgeDocument { title: string; canvasId?: string; workspaceId?: string; markdown?: string; content?: CanvasStoredContent | string | null }

export interface SdlcHubKnowledge {
  /** Pinned Knowledge Files, in full. */
  documents: Array<{ title: string; markdown: string }>;
  files: Array<{ canvasId: string; title: string }>;
  skills: Array<{ skillId: string; pinned: boolean }>;
  /** Undefined outside a hub, and from a Spaces that predates it. */
  isHubAdmin?: boolean;
}

export async function loadSdlcHubKnowledge(channelId: string, userId: string): Promise<SdlcHubKnowledge | undefined> {
  const auth = spacesServiceAuth();
  if (!auth) return undefined;
  const response = (await spacesFetch(
    "/api/internal/sdlc/agent/hub-knowledge",
    // Runs at every SDLC run start, which the 30 s default would stall.
    { method: "POST", headers: clawLaneHeaders(), body: JSON.stringify({ channelId, actorUserId: userId }), signal: AbortSignal.timeout(5_000) },
    auth,
  )) as Omit<Partial<SdlcHubKnowledge>, "documents"> & { documents?: HubKnowledgeDocument[] };
  return {
    documents: await openHubDocuments(response.documents ?? []),
    files: response.files ?? [],
    skills: response.skills ?? [],
    ...(typeof response.isHubAdmin === "boolean" ? { isHubAdmin: response.isHubAdmin } : {}),
  };
}

// TODO(claw-enc): move to the claw encryption service
async function openHubDocuments(documents: HubKnowledgeDocument[]): Promise<Array<{ title: string; markdown: string }>> {
  const opened = await Promise.all(
    documents.map(async (d) => {
      try {
        const title = openLaneField(d.title) as string;
        const content = openSealedCanvasContent(d.content);
        if (!isEncryptedBlob(content)) return { title, markdown: d.markdown ?? "" };
        if (!d.canvasId || !d.workspaceId) return null;
        return { title, markdown: (await decryptCanvasBlob(d.workspaceId, d.canvasId, content)).markdown };
      } catch (err) {
        log.warn("[sdlc-hub-knowledge] document decrypt failed", { canvasId: d.canvasId, error: errMsg(err) });
        return null;
      }
    }),
  );
  return opened.filter((d): d is { title: string; markdown: string } => d !== null);
}

// Every listed file is a prompt line in every hub run.
const HUB_FILE_LIST_CAP = 50;

/** Pinned items in full, then the other Knowledge Files by name. Unpinned skills travel as skills, not here. */
export function renderSdlcHubKnowledge(
  knowledge: SdlcHubKnowledge,
  pinnedSkills: Array<{ name: string; content: string }>,
): string | undefined {
  const pinned = [
    ...knowledge.documents.map((document) => `## ${document.title}\n\n${document.markdown}`),
    ...pinnedSkills.map((skill) => `## Skill: ${skill.name}\n\n${skill.content}`),
  ];
  if (pinned.length === 0 && knowledge.files.length === 0) return undefined;
  return [
    "# Hub Knowledge",
    "Knowledge for this SDLC hub. It can lag the code, so check the code before relying on a detail.",
    ...pinned,
    ...(knowledge.files.length > 0
      ? [
          `## Knowledge Files\n\nNot loaded. Read one with ${SDLC_TOOL_NAMES.readArtifact} and its canvasId when the request touches its subject.\n\n` +
            knowledge.files.slice(0, HUB_FILE_LIST_CAP).map((file) => `- ${file.title} (canvasId ${file.canvasId})`).join("\n") +
            (knowledge.files.length > HUB_FILE_LIST_CAP
              ? `\n\n${knowledge.files.length - HUB_FILE_LIST_CAP} more are not listed. Find them with ${SDLC_TOOL_NAMES.listArtifacts}.`
              : ""),
        ]
      : []),
  ].join("\n\n");
}

type HubRunSkill = Prisma.SkillGetPayload<{ include: { files: true } }>;

/** Which Linked Skills a hub run may load: global ones only. A personal one waits for a claw admin's approval, its owner's runs included. */
export function hubRunSkillWhere(skillIds: string[], orgId: string): Prisma.SkillWhereInput {
  return { id: { in: skillIds }, orgId, enabled: true, scope: "global" };
}

/** What a hub adds to one user's run: the Hub Knowledge text and the Linked Skills it may load. */
export async function loadHubRunContext(
  channelId: string,
  // Hub membership is keyed by the Spaces user id.
  spacesUserId: string,
  orgId: string,
): Promise<{ text?: string; skills: HubRunSkill[] }> {
  const hub = await loadSdlcHubKnowledge(channelId, spacesUserId);
  if (!hub) return { skills: [] };
  // Every channel run reaches here, and only a hub has links.
  const skills =
    hub.skills.length === 0
      ? []
      : await prisma.skill
          .findMany({
            where: hubRunSkillWhere(hub.skills.map((skill) => skill.skillId), orgId),
            include: { files: true },
          })
          // The Knowledge Files still reach the run when the skill lookup fails.
          .catch((err: unknown) => {
            log.warn(`[sdlc] failed to load Linked Skills for hub ${channelId}: ${errMsg(err)}`);
            return [] as HubRunSkill[];
          });
  const pinnedIds = new Set(hub.skills.filter((skill) => skill.pinned).map((skill) => skill.skillId));
  const knowledge = renderSdlcHubKnowledge(hub, skills.filter((skill) => pinnedIds.has(skill.id)));
  const role =
    hub.isHubAdmin === undefined
      ? undefined
      : `The user in this run is ${hub.isHubAdmin ? "a" : "not a"} hub admin.`;
  const text = [role, knowledge].filter(Boolean).join("\n\n");
  // Pinned skills stay in `skills` too: the text carries their body, the skill entry their files.
  return { ...(text ? { text } : {}), skills };
}

/**
 * Links a skill made during a hub run to that hub, then asks a claw admin to make it global: until then
 * no hub run loads it. A non-admin's skill, or one made outside a hub, stays personal with no request.
 */
export async function linkSdlcHubSkill(channelId: string, userId: string, skillId: string): Promise<void> {
  const auth = spacesServiceAuth();
  if (!auth) return;
  // Spaces checks hub membership by the Spaces user id. Callers pass it when they have it; a Claw id is converted.
  const actorUserId = await spacesUserIdForClawUser(userId);
  const result = (await spacesFetch(
    "/api/internal/sdlc/agent/hub-skill",
    { method: "POST", body: JSON.stringify({ channelId, actorUserId, skillId }), signal: AbortSignal.timeout(5_000) },
    auth,
  ).catch((err: unknown) => {
    if (err instanceof SpacesApiError && err.status === 403) return { linked: false };
    throw err;
  })) as { linked?: boolean };
  if (!result.linked) return;
  // The same request "Share with everyone" sends, from the owner, at most one pending.
  const skill = await prisma.skill.findUnique({ where: { id: skillId } });
  if (!skill?.ownerUserId || skill.scope === "global") return;
  if (await agentRequestRepository.findPendingSkill(skill.id)) return;
  await agentRequestRepository.create({
    targetType: "skill",
    skillId: skill.id,
    skillSlug: skill.slug,
    requestType: "push_to_global",
    requesterId: skill.ownerUserId,
    orgId: skill.orgId,
  });
  await writeAuditLog({
    actorUserId: skill.ownerUserId,
    eventType: "REQUEST_CREATED",
    targetId: skill.id,
    description: `push_to_global request for skill "${skill.name}"`,
  });
}
