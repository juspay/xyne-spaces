/**
 * Ids the runtime routes take: card clicks, run callbacks, devices.
 *
 *   self          one of the person's own ids (canonical, Spaces, workspace aliases)
 *   ownSubagent   a subagent of the run's own agent: its org, enabled, and in the agent's tool
 *                 selection (an orchestrator's selection is open: any of its org's subagents)
 *   ownQuestion   a pending question the run's person was asked
 *   orgAgent      an agent id in the person's own org
 *   canvasRun     the run is the one generating this desk canvas (its conversation is the canvas's)
 */
import type { Request } from "express";
import { resolveAgentToolsConfig } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { getQuestion } from "../../lib/pending-questions.js";
import { isPerson, isSelf, type Principal } from "../principal.js";

export function self(p: Principal, userId: string): boolean {
  return isSelf(p, userId);
}

const AGENT_SELECT = { orgId: true, slug: true, config: true, delegationTier: true } as const;

/** The agent the run acts for: by its Spaces app when the token names one, else by slug in the run's org. */
async function runAgent(p: Principal, req: Request) {
  if (p.kind !== "run") return null;
  const appId = req.session?.spacesAppId;
  if (appId) return prisma.agent.findUnique({ where: { spacesAppId: appId }, select: AGENT_SELECT });
  if (!p.agentSlug || !p.orgId) return null;
  return prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug: p.agentSlug } }, select: AGENT_SELECT });
}

export async function ownSubagent(p: Principal, subagentId: string, req: Request): Promise<boolean> {
  const agent = await runAgent(p, req);
  if (!agent || (p.kind === "run" && p.agentSlug && p.agentSlug !== agent.slug)) return false;
  const selection = resolveAgentToolsConfig(agent.config as Record<string, unknown> | null, agent.delegationTier);
  const names = selection ? (selection.subagents ?? []).filter((n): n is string => typeof n === "string" && !!n) : undefined;
  if (names?.length === 0) return false;
  const subagent = await prisma.subagentDefinition.findFirst({
    where: { id: subagentId, orgId: agent.orgId, enabled: true, ...(names ? { name: { in: names } } : {}) },
    select: { id: true },
  });
  return !!subagent;
}

export async function ownQuestion(p: Principal, questionId: string): Promise<boolean> {
  if (!isPerson(p)) return false;
  const question = await getQuestion(questionId);
  return !!question && isSelf(p, question.userId);
}

export async function canvasRun(p: Principal, canvasId: string): Promise<boolean> {
  if (p.kind !== "run") return false;
  const run = await prisma.agentRun.findUnique({ where: { sessionId: p.sessionId }, select: { conversationId: true } });
  return run?.conversationId === `desk-canvas-${canvasId}`;
}

export async function orgAgent(p: Principal, agentId: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.agent.findFirst({ where: { id: agentId, orgId: p.orgId }, select: { id: true } }));
}
