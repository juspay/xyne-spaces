/**
 * The generated routing card: what Spaces matches channel questions against to pick an
 * agent nobody tagged, unless the owner wrote their own text. xyne-claw writes it from
 * the agent's description, tools and skills (routing-card.ts); this keeps it current.
 * The prompt is sealed (G4) and never sent; its version still marks the card stale. Run
 * tasks and answers are markers (G4), so what people asked it is no longer evidence.
 *
 * Regenerated when the prompt or tools change, so the daily sweep costs an LLM call per
 * changed agent, not per agent.
 */

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { runAs } from "../acl/principal.js";
import { agentPrincipal, servicePrincipal, userPrincipal } from "../acl/identity.js";
import { CONFIG } from "../config.js";
import { runtimeAuthHeaders } from "../lib/internal-call.js";
import { createLogger } from "../logger.js";
import { isProactivityEnabled, readGeneratedCard, type GeneratedCard } from "./config.js";
import { usageHeaders } from "../lib/http.js";
import { internalFetch } from "../lib/safe-fetch.js";

const log = createLogger("agent-proactivity-card");

const TOOL_KEYS = ["direct", "custom", "subagents", "callableAgents"] as const;

interface CardSource {
  name: string;
  description: string;
  tools: string[];
  /** Attached skills as "name: description", which say what it knows how to do. */
  skills: string[];
}

function cardSource(agent: {
  name: string;
  description: string;
  config: unknown;
  skills: Array<{ skill: { name: string; description: string; enabled: boolean } }>;
}): CardSource {
  const tools = ((agent.config as { tools?: Record<string, unknown> } | null)?.tools ?? {}) as Record<string, unknown>;
  const names = TOOL_KEYS.flatMap((key) =>
    Array.isArray(tools[key]) ? (tools[key] as unknown[]).filter((t): t is string => typeof t === "string") : [],
  );
  return {
    name: agent.name,
    description: agent.description,
    tools: [...new Set(names)].sort(),
    skills: agent.skills
      .filter(({ skill }) => skill.enabled)
      .map(({ skill }) => `${skill.name}: ${skill.description}`.trim())
      .sort(),
  };
}

const hashOf = (source: CardSource, promptVersion: number | null): string =>
  createHash("sha256").update(JSON.stringify({ ...source, promptVersion })).digest("hex");

/**
 * Regenerates the card when it is missing or stale, or always with `force`, which also
 * overrides a disabled agent. Only for
 * agents with a Spaces bot: no bot, no channel to answer in.
 */
export async function refreshRoutingCard(agentId: string, opts: { force?: boolean } = {}): Promise<GeneratedCard | null> {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId },
    select: {
      slug: true,
      orgId: true,
      name: true,
      description: true,
      activePromptVersion: true,
      config: true,
      spacesAppUserId: true,
      skills: { select: { skill: { select: { name: true, description: true, enabled: true } } } },
    },
  });
  if (!agent?.spacesAppUserId) return null;
  // No LLM call for an agent switched off; a manual regenerate (force) still writes.
  if (!opts.force && !isProactivityEnabled(agent.config)) return null;

  const source = cardSource(agent);
  const sourceHash = hashOf(source, agent.activePromptVersion);
  const current = readGeneratedCard(agent.config);
  if (!opts.force && current?.sourceHash === sourceHash) return current;

  const url = `${CONFIG.xyneClawUrl}/generate-routing-card`;
  const res = await internalFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...runtimeAuthHeaders("POST", url),
      ...usageHeaders({ agentSlug: agent.slug, orgId: agent.orgId }),
    },
    body: JSON.stringify({ ...source, asked: [] }),
    signal: AbortSignal.timeout(240_000),
  });
  const body = (await res.json().catch(() => null)) as { success?: boolean; data?: { card?: string }; error?: string } | null;
  const text = body?.data?.card?.trim();
  if (!res.ok || !text) throw new Error(body?.error ?? `generate-routing-card returned ${res.status}`);

  const card: GeneratedCard = { text, sourceHash, generatedAt: new Date().toISOString() };
  await saveCard(agentId, card);
  log.info(`[card] generated agent=${agent.slug} chars=${text.length}`);
  return card;
}

/** `config`, as a page sends it, with the card `stored` has: the page's own is as old as the page. */
export function withStoredCard(config: Record<string, unknown>, stored: Record<string, unknown>): Record<string, unknown> {
  if (!config["proactivity"]) return config;
  const { generated: _old, ...own } = config["proactivity"] as Record<string, unknown>;
  const generated = (stored["proactivity"] as Record<string, unknown> | undefined)?.["generated"];
  return { ...config, proactivity: { ...own, ...(generated ? { generated } : {}) } };
}

/**
 * Writes only the card into the agent's config, whose revision stays (withStoredCard). The update applies only if the config is
 * still what was read, so an owner saving other settings meanwhile is never overwritten;
 * on a clash it reads again.
 */
async function saveCard(agentId: string, card: GeneratedCard): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await prisma.agent.findUnique({ where: { id: agentId }, select: { config: true, updatedAt: true } });
    if (!row) return;
    const config = (row.config ?? {}) as Record<string, unknown>;
    const proactivity = (config["proactivity"] ?? {}) as Record<string, unknown>;
    const { count } = await prisma.agent.updateMany({
      where: { id: agentId, updatedAt: row.updatedAt },
      data: { config: { ...config, proactivity: { ...proactivity, generated: card } } as unknown as Prisma.InputJsonValue },
    });
    if (count === 1) return;
  }
  throw new Error("agent config kept changing while saving its routing card");
}

/**
 * Every agent with a Spaces bot whose card is missing or stale. One at a time: it's an LLM call
 * each. Each runs as the agent's owner in its org, or as the agent when it has none.
 */
export async function refreshStaleRoutingCards(): Promise<{ checked: number; failed: number }> {
  const agents = await runAs(servicePrincipal("scheduler"), () => prisma.agent.findMany({
    where: { enabled: true, spacesAppUserId: { not: null } },
    select: { id: true, slug: true, orgId: true, ownerUserId: true },
  }));
  let failed = 0;
  for (const agent of agents) {
    const refresh = async () => {
      const editor = agent.ownerUserId ? await userPrincipal(agent.ownerUserId, agent.orgId) : agentPrincipal(agent.orgId, agent.slug);
      return runAs(editor, () => refreshRoutingCard(agent.id));
    };
    await refresh().catch((err: unknown) => {
      failed += 1;
      log.warn(`[card] refresh failed agent=${agent.slug}: ${err instanceof Error ? err.message : err}`);
    });
  }
  return { checked: agents.length, failed };
}
