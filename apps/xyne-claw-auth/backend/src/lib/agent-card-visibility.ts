import { userPrincipal } from "../acl/identity.js";
import { visibleWhere } from "../acl/policies/agent-list.js";
import { currentPrincipal, isPerson } from "../acl/principal.js";

export async function cardVisibleWhere({ userId, orgId }: { userId: string; orgId: string }) {
  const p = currentPrincipal();
  if (isPerson(p)) return p.orgId === orgId && p.ids.includes(userId) ? visibleWhere(p) : null;
  return visibleWhere(await userPrincipal(userId, orgId));
}
