import { buildAgentCardFlow, buildAgentSummaryFlow, hashSkillContent, MAX_AGENT_LIST_CARDS, withSpacesAppId, type AgentIdentity, type FlowDefinition } from "xyne-claw-shared";
import { cardVisibleWhere } from "./agent-card-visibility.js";
import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { agentRepository } from "../repositories/index.js";
import { agentRequestRepository } from "../repositories/agentRequestRepository.js";
import { chatMessageRepository } from "../repositories/chatMessageRepository.js";
import { buildAvailableToolsCatalog } from "../routes/tools.js";
import { errMsg } from "./errors.js";
import { AGENT_CARD_TEXT_OPENERS, PLATFORM_TEXT, withoutDraftPrompt } from "./transit.js";
import { heldOwnerOfRun, putText, textTarget, type HeldOwner } from "./data-plane.js";
import { isSealedText, refIdOf, sealedText, sealedTextMarkers } from "xyne-claw-shared/text-refs";
import {
  draftNote,
  expandMcpRequests,
  identityFromAgentRow,
  identityFromDraftSpec,
  isValidAgentSlug,
  listCallableAgentOptions,
  resolveAgentCapabilities,
  resolveDraftExtras,
  toConfigTools,
  toolIdsFromConfig,
  unknownMcpsNote,
  unknownProvidersNote,
  unknownToolsNote,
  type DraftAgentSpec,
} from "./agent-card.js";
import { postFlowCard, type FlowCardTarget } from "./flow-card-delivery.js";

const log = createLogger("agent-card");

const AGENT_SUMMARY_SAMPLE = 5;

async function agentOwnerCredit(
  ownerUserId: string | null | undefined,
): Promise<{ name?: string | null; id?: string | null } | undefined> {
  if (!ownerUserId) return undefined;
  const owner = await prisma.user
    .findUnique({ where: { id: ownerUserId }, select: { id: true, name: true } })
    .catch(() => null);
  return owner?.name ? { name: owner.name, id: owner.id } : undefined;
}

export interface AgentCardIdentity {
  agentSlug: string;
  orgId: string;
  userId: string;
  conversationId: string;
  /** The conversation of the run, when the card is posted in another one. */
  runConversationId?: string | undefined;
  channelId: string;
  spacesAppId: string | undefined;
}

export async function renderAgentProfileCard(
  targetSlug: string,
  id: AgentCardIdentity,
  target: FlowCardTarget,
): Promise<FlowDefinition | null> {
  const visible = await cardVisibleWhere(id);
  if (!visible) return null;
  const row = await prisma.agent.findFirst({ where: { ...visible, slug: targetSlug } });
  if (!row) {
    log.info(`[agent-card] profile card skipped — no agent "${targetSlug}" in org ${id.orgId}`);
    return null;
  }
  const catalog = await buildAvailableToolsCatalog(id.orgId);
  const resolved = await resolveAgentCapabilities(
    toolIdsFromConfig(row.config),
    catalog,
    id.userId,
    await listCallableAgentOptions(id.orgId, id.userId, row.slug),
  );
  const ownerCredit = await agentOwnerCredit(row.ownerUserId);
  const flow = withSpacesAppId(
    buildAgentCardFlow(
      { variant: "profile", agent: identityFromAgentRow(row, resolved, undefined, ownerCredit) },
      {
        agentSlug: id.agentSlug,
        targetSlug,
        userId: id.userId,
        conversationId: id.conversationId,
        channelId: id.channelId,
      },
    ),
    id.spacesAppId,
  );
  const posted = await postFlowCard(flow, target);
  log.info(`[agent-card] posted profile card for ${targetSlug} conv=${id.conversationId}`);
  return posted;
}

export async function renderAgentSummaryCard(
  id: AgentCardIdentity,
  target: FlowCardTarget,
): Promise<FlowDefinition | null> {
  const visible = await cardVisibleWhere(id);
  if (!visible) return null;
  const where = { ...visible, enabled: true };
  const [total, globalCount, sampleAgents] = await Promise.all([
    prisma.agent.count({ where }),
    prisma.agent.count({ where: { ...where, scope: "global" } }),
    prisma.agent.findMany({
      where,
      select: { slug: true, name: true, description: true },
      orderBy: { name: "asc" },
      take: AGENT_SUMMARY_SAMPLE,
    }),
  ]);

  if (total === 0) {
    log.info(`[agent-card] summary skipped — no agents in org ${id.orgId}`);
    return null;
  }
  const flow = withSpacesAppId(
    buildAgentSummaryFlow(
      {
        total,
        global: globalCount,
        personal: total - globalCount,
        agents: sampleAgents.map((a) => ({
          slug: a.slug,
          name: a.name,
          ...(a.description ? { description: a.description } : {}),
        })),
      },
      {
        agentSlug: id.agentSlug,
        userId: id.userId,
        conversationId: id.conversationId,
        channelId: id.channelId,
      },
    ),
    id.spacesAppId,
  );
  const posted = await postFlowCard(flow, target);
  log.info(`[agent-card] posted roster summary (${total}) conv=${id.conversationId}`);
  return posted;
}

export async function renderAgentProfileListCard(
  slugs: string[],
  id: AgentCardIdentity,
  target: FlowCardTarget,
): Promise<FlowDefinition | null> {
  const visible = await cardVisibleWhere(id);
  if (!visible) return null;
  const unique = [...new Set(slugs.map((slug) => slug.trim()).filter((slug) => slug.length > 0))];
  const capped = unique.slice(0, MAX_AGENT_LIST_CARDS);

  const found = new Map((await prisma.agent.findMany({
    where: { ...visible, slug: { in: capped } },
    select: { slug: true, name: true, description: true },
  })).map((row) => [row.slug, row]));
  const rows = [];
  for (const slug of capped) {
    const row = found.get(slug);
    if (!row) {
      log.info(`[agent-card] list row skipped — no agent "${slug}" in org ${id.orgId}`);
      continue;
    }
    rows.push({
      slug: row.slug,
      name: row.name,
      ...(row.description ? { description: row.description } : {}),
    });
  }

  if (rows.length === 0) {
    log.info(`[agent-card] list card skipped — none of ${unique.length} slugs resolved`);
    return null;
  }
  const flow = withSpacesAppId(
    buildAgentSummaryFlow(
      { total: rows.length, agents: rows },
      {
        agentSlug: id.agentSlug,
        userId: id.userId,
        conversationId: id.conversationId,
        channelId: id.channelId,
      },
      `${rows.length} ${rows.length === 1 ? "agent" : "agents"} that can help`,
    ),
    id.spacesAppId,
  );
  const posted = await postFlowCard(flow, target);
  log.info(`[agent-card] posted ${rows.length} matching agents conv=${id.conversationId}`);
  return posted;
}

export async function retireSupersededAgentCards(
  requestIds: string[],
  conversationId: string,
): Promise<void> {
  for (const requestId of requestIds) {
    const screenId = `agent-card-${requestId}`;
    const row = await prisma.chatMessage.findFirst({
      where: { conversationId, uiFlows: { array_contains: [{ screenId }] } },
      select: { id: true, uiFlows: true },
    });
    if (!row || !Array.isArray(row.uiFlows)) {
      log.info(`[agent-card] no card to retire for superseded request ${requestId} in ${conversationId}`);
      continue;
    }

    const stored = (row.uiFlows as Array<Record<string, unknown>>).find(
      (flow) => flow?.["screenId"] === screenId,
    );
    const components = stored?.["components"];
    const card = Array.isArray(components) ? (components[0] as Record<string, unknown> | undefined) : undefined;
    const cardProps = card?.["props"] as Record<string, unknown> | undefined;
    if (!stored || !cardProps || cardProps["phase"] !== "pending") continue;

    const patched = {
      ...stored,
      components: [{ ...card, props: { ...cardProps, phase: "superseded" } }],
    };
    const replaced = await chatMessageRepository
      .replaceUiFlow(row.id, screenId, withoutDraftPrompt(patched))
      .catch((err: unknown) => {
        log.warn(`[agent-card] retiring ${screenId} on ${row.id} failed: ${errMsg(err)}`);
        return false;
      });
    if (replaced) log.info(`[agent-card] retired superseded card ${screenId} on ${row.id}`);
    else log.info(`[agent-card] card ${screenId} not on row ${row.id}; nothing retired`);
  }
}

export type AgentDraftCardResult =
  | { ok: false; reason: "invalid-slug" | "duplicate"; message: string }
  | { ok: true; flow: FlowDefinition; identity: AgentIdentity; requestId: string; leadIn: string };

/** Lead-in shown above a draft card: the agent's own summary when present. */
export function agentDraftLeadIn(spec: Pick<DraftAgentSpec, "summary">): string {
  return spec.summary?.trim() || PLATFORM_TEXT.agentDraftLeadIn;
}

/**
 * Surface-neutral half of the propose-agent draft card: validates the slug,
 * rejects duplicates while the agent can still be re-asked, resolves the
 * requested capabilities against THIS org's catalog, persists the draft as an
 * AgentRequest (superseding stale drafts — the approve path re-reads
 * `proposedContent`, so the card is display only) and builds the pending card.
 *
 * Delivery stays with the caller (Spaces thread vs Xyne AI row), so both
 * surfaces share one validation + persistence path and cannot drift.
 */
export async function resolveDraftCapabilities(spec: DraftAgentSpec, orgId: string, userId: string) {
  const catalog = await buildAvailableToolsCatalog(orgId);
  const callableOptions = await listCallableAgentOptions(orgId, userId, spec.slug);
  const expandedMcps = expandMcpRequests(spec.mcps, catalog);
  const resolved = await resolveAgentCapabilities(
    [...(spec.tools ?? []), ...expandedMcps.tokens],
    catalog,
    userId,
    callableOptions,
  );
  return { resolved, expandedMcps };
}

/**
 * Record a draft as a pending `agent_create` request (superseding the proposer's stale ones). The
 * request holds the spec with its prompt as a draft text's marker: the prompt goes to the data
 * plane (reason agent-builder), the rest of the spec, which approval reads, stays as it came.
 * `madeIn`: the conversation an agent drafted it in. That prompt is sealed, and moves at the data
 * plane without being opened here.
 */
export async function createAgentDraftRequest(spec: DraftAgentSpec, requesterId: string, orgId: string, madeIn?: HeldOwner) {
  const outcome = await agentRequestRepository.supersedeAndCreateAgentCreate({
    agentSlug: spec.slug,
    requesterId,
    orgId,
    proposedContent: JSON.stringify({ ...spec, systemPrompt: "" }),
    proposedContentHash: "",
  });
  const put = await putText({ orgId, userId: requesterId }, {
    target: textTarget("draft", { orgId, requestId: outcome.request.id, requesterId }),
    source: isSealedText(spec.systemPrompt) || refIdOf(spec.systemPrompt)
      // Only create-agent goes through the sign route, which turns its markers into `sealed:r_…`.
      ? { call: { tool: isSealedText(spec.systemPrompt) ? "create-agent" : "propose-agent", systemPrompt: spec.systemPrompt, owner: madeIn } }
      : { plain: spec.systemPrompt, reason: "agent-builder" },
  });
  const proposedContent = JSON.stringify({ ...spec, systemPrompt: put.marker });
  await prisma.agentRequest.update({ where: { id: outcome.request.id }, data: { proposedContent, proposedContentHash: hashSkillContent(proposedContent) } });
  return outcome;
}

export async function prepareAgentDraftCard(
  drafted: DraftAgentSpec,
  id: AgentCardIdentity,
): Promise<AgentDraftCardResult> {
  // In the request and on the card these aren't markers, which a post would be refused for.
  const onCard = (text: string): string => { const ref = refIdOf(text); return ref ? sealedText(ref) : text; };
  const spec = { ...drafted, description: onCard(drafted.description), ...(drafted.summary ? { summary: onCard(drafted.summary) } : {}) };
  if (!isValidAgentSlug(spec.slug)) {
    log.warn(`[agent-card] rejected draft with invalid slug "${spec.slug}" conv=${id.conversationId}`);
    return {
      ok: false,
      reason: "invalid-slug",
      message: `${AGENT_CARD_TEXT_OPENERS[1]}${spec.slug}\` isn't a usable identifier. Ask me again with a simple name like "ticket triage".`,
    };
  }

  const existing = await agentRepository.findBySlug(spec.slug, id.orgId);
  if (existing) {
    log.info(`[agent-card] draft dropped — slug ${spec.slug} already exists in org ${id.orgId}`);
    return {
      ok: false,
      reason: "duplicate",
      message: `${AGENT_CARD_TEXT_OPENERS[2]}${existing.name}** (\`${spec.slug}\`) already exists here, so I didn't create a draft. Ask me again with a different name, or edit the existing agent.`,
    };
  }

  const { resolved, expandedMcps } = await resolveDraftCapabilities(spec, id.orgId, id.userId);
  if (expandedMcps.unknown.length > 0) {
    log.info(`[agent-card] draft ${spec.slug}: unmatched MCPs [${expandedMcps.unknown.join(", ")}]`);
  }
  if (resolved.unknown.length > 0) {
    log.info(`[agent-card] draft ${spec.slug}: unmatched tools [${resolved.unknown.join(", ")}]`);
  }

  const madeIn = await heldOwnerOfRun({ orgId: id.orgId, userId: id.userId, agentSlug: id.agentSlug, conversationId: id.runConversationId || id.conversationId });
  const outcome = await createAgentDraftRequest(spec, id.userId, id.orgId, madeIn);
  if (outcome.supersededCount > 0) {
    log.info(`[agent-card] superseded ${outcome.supersededCount} stale draft(s) for ${spec.slug} by ${id.userId}`);
    void retireSupersededAgentCards(outcome.supersededIds, id.conversationId).catch((err: unknown) => {
      log.warn(`[agent-card] retiring superseded cards failed for ${spec.slug}: ${errMsg(err)}`);
    });
  }

  const draftExtras = await resolveDraftExtras(spec, id.orgId, id.userId);
  const cardNote = draftNote(
    unknownToolsNote(resolved.unknown),
    unknownMcpsNote(expandedMcps.unknown),
    unknownProvidersNote(draftExtras.unknownProviders ?? []),
  );
  const identity = identityFromDraftSpec(spec, resolved, id.agentSlug, draftExtras);
  const flow = withSpacesAppId(
    buildAgentCardFlow(
      {
        variant: "draft",
        phase: "pending",
        agent: identity,
        toolSelection: toConfigTools(resolved),
        ...(cardNote ? { note: cardNote } : {}),
      },
      {
        requestId: outcome.request.id,
        agentSlug: id.agentSlug,
        userId: id.userId,
        conversationId: id.conversationId,
        ...(id.runConversationId && id.runConversationId !== id.conversationId ? { runConversationId: id.runConversationId } : {}),
        ...(id.channelId ? { channelId: id.channelId } : {}),
      },
    ),
    id.spacesAppId,
  );
  return { ok: true, flow, identity, requestId: outcome.request.id, leadIn: sealedTextMarkers(agentDraftLeadIn(spec)) };
}

/** Markdown transcript line for a drafted agent — what the chat shows for the
 *  turn when the interactive card is not rendered (history, exports). */
export function agentDraftTranscript(identity: AgentIdentity): string {
  const capabilityLine = identity.capabilities?.length
    ? `\n\n**Capabilities:** ${identity.capabilities.map((c) => c.label).join(", ")}`
    : "";
  return `${AGENT_CARD_TEXT_OPENERS[0]}${identity.name}** (\`${identity.slug}\`)\n\n${sealedTextMarkers(identity.description ?? "")}${capabilityLine}\n\n_Approve the card to create it._`;
}
