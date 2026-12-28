/**
 * Memory banks: what an agent remembers. Each agent has one, named by the agent's slug.
 *
 *   guard({ who: ["user"], params: { agentSlug: memoryBank.read } })
 *   → read(p, "my-agent")   may this person read this agent's memories?
 *
 *   rule          a person passes if                             a run passes if
 *   read          they may see the agent                         the bank is its own agent's
 *   write         they may edit the agent                        the bank is its own agent's
 *   wipe          they own the agent or are an agent admin       never
 *   review        write, for the agent the review is about       never
 *   batch         write, for the agent the batch is about        never
 *   backfillJob   the job is this org's and this agent's         never
 *
 * The digital twin's bank is different: everyone shares one bank, and each memory is tagged with its
 * person. So any person may read and write it, and the routes filter to their own tag.
 *
 * read and write also open the agent's recall hits (which memories were used), because those rows are
 * stored per person and the page counts them for everyone.
 */
import { isDigitalTwinAgent } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { AGENT_BACKFILL_QUEUE_NAME, getAgentBackfillQueue, type AgentBackfillJobData } from "../../queue/agent-backfill-queue.js";
import { openJob } from "../../queue/sealed-job.js";
import { addGrant, isPersonInOrg, isSelf, type Principal } from "../principal.js";
import * as agent from "./agent.js";
import * as org from "./org.js";
import { openSessions } from "./agent-run.js";

/** Is this the digital twin's bank, asked for by someone in an org? */
function twinBank(p: Principal, slug: string): boolean {
  return isDigitalTwinAgent(slug) && isPersonInOrg(p);
}

/** Is `p` a run of the agent whose bank this is? */
function runOfAgent(p: Principal, slug: string): boolean {
  return p.kind === "run" && !!p.orgId && agent.ownRun(p, slug);
}

/** Let this request read everyone's recall hits for this agent, not only the person's own. */
function openRecallHits(p: Principal, slug: string): void {
  if (isPersonInOrg(p)) addGrant("MemoryRecallHit", { orgId: p.orgId, agentSlug: slug }, { read: true });
}

/** May `p` read this agent's memories? */
export async function read(p: Principal, slug: string): Promise<boolean> {
  if (p.kind === "run") return runOfAgent(p, slug);
  if (twinBank(p, slug)) return true;
  if (!(await agent.see(p, slug))) return false;
  openRecallHits(p, slug);
  return true;
}

/** May `p` change this agent's memories? */
export async function write(p: Principal, slug: string): Promise<boolean> {
  if (p.kind === "run") return runOfAgent(p, slug);
  if (twinBank(p, slug)) return true;
  if (!(await agent.edit(p, slug))) return false;
  openRecallHits(p, slug);
  return true;
}

/**
 * May `p` clear this agent's memories? It can't be undone and affects everyone using the agent, so
 * editing isn't enough. Never the twin's bank.
 */
export async function wipe(p: Principal, slug: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId || isDigitalTwinAgent(slug)) return false;
  const row = await prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { ownerUserId: true } });
  if (!row) return false;
  return isSelf(p, row.ownerUserId) || org.agentAdmin(p);
}

/** May `p` handle this pending memory review? */
export async function review(p: Principal, id: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  const row = await prisma.pendingMemoryReview.findFirst({ where: { id, orgId: p.orgId }, select: { agentSlug: true } });
  return !!row && write(p, row.agentSlug);
}

/**
 * May `p` handle this batch of reviews? A batch lists other people's sessions, so this also opens
 * those runs.
 */
export async function batch(p: Principal, id: string): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  const row = await prisma.pendingBatchReview.findFirst({ where: { id, orgId: p.orgId }, select: { agentSlug: true, sessionIds: true } });
  if (!row || !(await write(p, row.agentSlug))) return false;
  openSessions(p, row.agentSlug, row.sessionIds);
  return true;
}

/**
 * Is this backfill job for the caller's org and the agent in the URL? Whether they may change that
 * agent is checked by `write` on the same route.
 */
export async function backfillJob(p: Principal, jobId: string, req: { params: Record<string, string | undefined> }): Promise<boolean> {
  if (p.kind !== "user" || !p.orgId) return false;
  const job = openJob<AgentBackfillJobData>(AGENT_BACKFILL_QUEUE_NAME, await getAgentBackfillQueue().getJob(jobId));
  return !!job && job.orgId === p.orgId && job.agentSlug === req.params["agentSlug"];
}
