/**
 * Search evals: an org's sheets and runs, for the people in that org with Search Eval access (an
 * org admin or the SEARCH_EVAL_ACCESS role). A sheet or run of another org is not found.
 *
 *   access   the person may use Search Evals in their own org
 *   sheet    access, and the sheet is the org's
 *   run      access, and the run is the org's
 */
import { prisma } from "../../db.js";
import { hasSearchEvalAccess } from "../../middleware/agent-acl.js";
import { isPerson, type Principal } from "../principal.js";

export async function access(p: Principal): Promise<boolean> {
  return isPerson(p) && !!p.orgId && hasSearchEvalAccess(p.userId, p.orgId);
}

export async function sheet(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId || !(await access(p))) return false;
  return !!(await prisma.searchEvalSheet.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}

export async function run(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId || !(await access(p))) return false;
  return !!(await prisma.searchEvalRun.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}
