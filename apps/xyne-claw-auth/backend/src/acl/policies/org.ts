/**
 * A person's role in their own org. Most of these take no id, so a route uses them as its `check`:
 *
 *   guard({ who: ["user"], check: org.admin })
 *   → admin(p)   is this person an admin of their org?
 *
 *   member       anyone in an org
 *   agentAdmin   may manage all of the org's agents; every org admin is one too
 *   admin        manages the org itself: members, admins, connectors
 *
 * There is no admin of every org: these only ever look at the caller's own.
 */
import { isAgentAdmin, isOrgAdmin } from "../../middleware/agent-acl.js";
import { isPersonInOrg, memoized, type Principal } from "../principal.js";

/** Is `p` in an org? */
export function member(p: Principal): boolean {
  return isPersonInOrg(p);
}

/** Is `p` an admin of their org? */
export async function admin(p: Principal): Promise<boolean> {
  return isPersonInOrg(p) && isOrgAdmin(p.userId, p.orgId);
}

/** Is `p` an agent admin of their org? Looked up once per request, since many rules ask it. */
export async function agentAdmin(p: Principal): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return memoized(`agentAdmin:${p.userId}:${p.orgId}`, () => isAgentAdmin(p.userId, p.orgId));
}

/** Is this org id the caller's own org? For routes that take an org id. */
export function ownOrg(p: Principal, orgId: string): boolean {
  return isPersonInOrg(p) && p.orgId === orgId;
}
