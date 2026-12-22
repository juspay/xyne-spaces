import { currentPrincipal, isPerson } from "../../acl/principal.js";
import { orgView } from "../../acl/policies/agent-run.js";

/**
 * Whether the acting run (routes/mcp.ts enters it) is an agent admin's run in `orgId`: then the
 * org's runs are open to it for this call, as they are to the admin (orgView). An agent-owned run
 * is no one's admin.
 */
export async function adminRunOf(orgId: string): Promise<boolean> {
  const p = currentPrincipal();
  return isPerson(p) && p.orgId === orgId && orgView(p);
}
