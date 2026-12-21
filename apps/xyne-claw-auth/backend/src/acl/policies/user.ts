/**
 * People, by any of their ids (canonical Claw id, Spaces id, workspace alias).
 *
 *   self      one of the principal's own ids
 *   sameOrg   a person in the principal's own org (a typeahead, a share target)
 */
import { findUserByAnyId } from "../../lib/users-jit.js";
import { isPerson, isSelf, type Principal } from "../principal.js";

export function self(p: Principal, id: string): boolean {
  return isSelf(p, id.trim());
}

export async function sameOrg(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const user = await findUserByAnyId(id);
  return !!user && user.orgId === p.orgId;
}
