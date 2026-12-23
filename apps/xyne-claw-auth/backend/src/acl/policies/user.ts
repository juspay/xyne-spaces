/**
 * People, by any of their ids (Claw, Spaces or workspace).
 *
 *   guard({ who: ["user"], params: { userId: userAcl.self } })
 *   → self(p, "user-1")   is this the caller themselves?
 */
import { findUserByAnyId } from "../../lib/users-jit.js";
import { isPersonInOrg, isSelf, type Principal } from "../principal.js";

/** Is this the caller? */
export function self(p: Principal, id: string): boolean {
  return isSelf(p, id.trim());
}

/** Is this person in the caller's org? For looking someone up or sharing with them. */
export async function sameOrg(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const user = await findUserByAnyId(id);
  return !!user && user.orgId === p.orgId;
}
