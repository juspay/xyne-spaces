/**
 * Memory banks: one per agent per org (`bankIdForAgentOrg`), named by the agent's slug in the
 * principal's own org. The digital twin's bank is the exception: one bank, each person's memories
 * tagged `user:<id>`, and a person only ever reaches their own (the routes filter to that tag).
 *
 *   read     see the agent (acl/policies/agent.ts); twin: any person, their own memories only
 *   write    edit the agent (owner, EDITOR or CONTRIBUTOR share, agent admin); twin: any person
 *   wipe     clear the whole bank or a subsystem: the agent's owner or an agent admin
 *   a run    only its own agent's bank
 *
 * Reading or writing a shared bank opens that agent's recall hits in the org (MemoryRecallHit is
 * per person), so the hot list and hit counts cover every user of the agent.
 */
import { isDigitalTwinAgent } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { getAgentBackfillQueue } from "../../queue/agent-backfill-queue.js";
import { addGrant, isPerson, type Principal } from "../principal.js";
import * as agent from "./agent.js";
import * as org from "./org.js";
import { openSessions } from "./agent-run.js";

function twinBank(p: Principal, slug: string): boolean {
  return isDigitalTwinAgent(slug) && isPerson(p) && !!p.orgId;
}

function runOfAgent(p: Principal, slug: string): boolean {
  return p.kind === "run" && !!p.orgId && agent.ownRun(p, slug);
}

function openRecallHits(p: Principal, slug: string): void {
  if (isPerson(p) && p.orgId) addGrant("MemoryRecallHit", { orgId: p.orgId, agentSlug: slug });
}

export async function read(p: Principal, slug: string): Promise<boolean> {
  if (p.kind === "run") return runOfAgent(p, slug);
  if (twinBank(p, slug)) return true;
  if (!(await agent.see(p, slug))) return false;
  openRecallHits(p, slug);
  return true;
}

export async function write(p: Principal, slug: string): Promise<boolean> {
  if (p.kind === "run") return runOfAgent(p, slug);
  if (twinBank(p, slug)) return true;
  if (!(await agent.edit(p, slug))) return false;
  openRecallHits(p, slug);
  return true;
}

/** Irreversible and shared by every user of the agent, so not an editor's call. Never the twin. */
export async function wipe(p: Principal, slug: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId || isDigitalTwinAgent(slug)) return false;
  const row = await prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { ownerUserId: true } });
  if (!row) return false;
  if (row.ownerUserId && p.ids.includes(row.ownerUserId)) return true;
  return org.agentAdmin(p);
}

/** A review row of the principal's org (the PendingMemoryReview scope) on an agent they may edit. */
export async function review(p: Principal, id: string): Promise<boolean> {
  if (p.kind !== "user") return false;
  const row = await prisma.pendingMemoryReview.findUnique({ where: { id }, select: { agentSlug: true } });
  return !!row && write(p, row.agentSlug);
}

/** A batch of the principal's org on an agent they may edit: it lists other users' sessions, so it opens their runs. */
export async function batch(p: Principal, id: string): Promise<boolean> {
  if (p.kind !== "user") return false;
  const row = await prisma.pendingBatchReview.findUnique({ where: { id }, select: { agentSlug: true, sessionIds: true } });
  if (!row || !(await write(p, row.agentSlug))) return false;
  openSessions(p, row.agentSlug, row.sessionIds);
  return true;
}

/** A backfill job of this org and this agent (the route's `:agentSlug`, checked by `write`). */
export async function backfillJob(p: Principal, jobId: string, req: { params: Record<string, string | undefined> }): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  const job = await getAgentBackfillQueue().getJob(jobId);
  return !!job && job.data.orgId === p.orgId && job.data.agentSlug === req.params["agentSlug"];
}
