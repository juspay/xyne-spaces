/**
 * Ids that come from a running agent or a card click.
 *
 *   guard({ who: ["run"], body: { subagentId: ownSubagent } })
 *   → ownSubagent(p, "subagent-1", req)   may this run use this subagent?
 */
import type { Request } from "express";
import { resolveAgentToolsConfig } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { getQuestion } from "../../lib/pending-questions.js";
import { isCanvasRun } from "../../lib/callback-binding.js";
import { isPerson, isSelf, type Principal } from "../principal.js";

/** Is this one of the caller's own ids (Claw, Spaces or workspace)? */
export function self(p: Principal, userId: string): boolean {
  return isSelf(p, userId);
}

const AGENT_SELECT = { orgId: true, slug: true, config: true, delegationTier: true } as const;

/** The agent this run belongs to: by the Spaces app in its token, or else by slug in the run's org. */
async function runAgent(p: Principal, req: Request) {
  if (p.kind !== "run") return null;
  const appId = req.session?.spacesAppId;
  if (appId) return prisma.agent.findUnique({ where: { spacesAppId: appId }, select: AGENT_SELECT });
  if (!p.agentSlug || !p.orgId) return null;
  return prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug: p.agentSlug } }, select: AGENT_SELECT });
}

/**
 * May this run use this subagent? It must be switched on, in the agent's org, and picked in the
 * agent's tool settings.
 */
export async function ownSubagent(p: Principal, subagentId: string, req: Request): Promise<boolean> {
  const agent = await runAgent(p, req);
  if (!agent || (p.kind === "run" && p.agentSlug && p.agentSlug !== agent.slug)) return false;
  // The subagents picked for the agent. No selection at all means any of its org's; an empty one, none.
  const selection = resolveAgentToolsConfig(agent.config as Record<string, unknown> | null, agent.delegationTier);
  const names = selection ? (selection.subagents ?? []).filter((n): n is string => typeof n === "string" && !!n) : undefined;
  if (names?.length === 0) return false;
  const subagent = await prisma.subagentDefinition.findFirst({
    where: { id: subagentId, orgId: agent.orgId, enabled: true, ...(names ? { name: { in: names } } : {}) },
    select: { id: true },
  });
  return !!subagent;
}

/** Was this question asked to the caller (for a run, to the run's person)? */
export async function ownQuestion(p: Principal, questionId: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  const question = await getQuestion(questionId);
  return !!question && isSelf(p, question.userId);
}

/** Is this the run that is generating this canvas? */
export async function canvasRun(p: Principal, canvasId: string): Promise<boolean> {
  return p.kind === "run" && isCanvasRun(p.sessionId, canvasId);
}
