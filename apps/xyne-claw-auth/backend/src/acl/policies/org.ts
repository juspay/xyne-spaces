/**
 * Org roles, for the principal's own org only: an admin acts on their org's rows, never another's.
 *
 *   admin        on the org's data-plane admin list (isOrgAdmin)
 *   agentAdmin   may run all of the org's agents (isAgentAdmin: an org admin, or OrgMember.agentAdmin);
 *                asked once per request
 *   member       any person in an org
 */
import { isAgentAdmin, isOrgAdmin } from "../../middleware/agent-acl.js";
import { isPersonInOrg, memoized, type Principal } from "../principal.js";

export function member(p: Principal): boolean {
  return isPersonInOrg(p);
}

export async function admin(p: Principal): Promise<boolean> {
  return isPersonInOrg(p) && isOrgAdmin(p.userId, p.orgId);
}

export async function agentAdmin(p: Principal): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return memoized(`agentAdmin:${p.userId}:${p.orgId}`, () => isAgentAdmin(p.userId, p.orgId));
}

/** An id that must be the principal's own org (a body or query orgId). */
export function ownOrg(p: Principal, orgId: string): boolean {
  return isPersonInOrg(p) && p.orgId === orgId;
}
