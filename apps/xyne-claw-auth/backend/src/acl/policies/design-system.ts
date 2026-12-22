/**
 * An org's design systems, by id.
 *
 *   guard({ who: ["user"], params: { id: designSystem.edit } })
 *   → edit(p, "ds-1")   may this person change this design system?
 */
import { designSystemRepository } from "../../repositories/index.js";
import { isPersonInOrg, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

/** May `p` see it? Anyone in its org, since any agent of the org may use it. */
export async function see(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await designSystemRepository.findById(id, p.orgId));
}

/** May `p` change it? Whoever created it, or an agent admin. */
export async function edit(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const row = await designSystemRepository.findById(id, p.orgId);
  if (!row) return false;
  return p.ids.includes(row.createdBy) || agentAdmin(p);
}
