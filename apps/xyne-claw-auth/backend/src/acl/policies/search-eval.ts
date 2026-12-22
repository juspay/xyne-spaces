/**
 * Search evals: an org's test sheets for search, and the runs of them.
 *
 *   guard({ who: ["user"], params: { id: searchEval.sheet } })
 *   → sheet(p, "sheet-1")   may this person open this sheet?
 *
 * Being in the org isn't enough: it takes an org admin or someone with the SEARCH_EVAL_ACCESS role.
 */
import { prisma } from "../../db.js";
import { hasSearchEvalAccess } from "../../middleware/agent-acl.js";
import { isPersonInOrg, type Principal } from "../principal.js";

/** May `p` use search evals in their org? */
export async function access(p: Principal): Promise<boolean> {
  return isPersonInOrg(p) && hasSearchEvalAccess(p.userId, p.orgId);
}

/** May `p` open this sheet? They have access, and it's their org's. */
export async function sheet(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await access(p))) return false;
  return !!(await prisma.searchEvalSheet.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}

/** May `p` open this run? They have access, and it's their org's. */
export async function run(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p) || !(await access(p))) return false;
  return !!(await prisma.searchEvalRun.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}
