/**
 * Org design systems, by id in the principal's own org. Reads are org-wide (every agent in the
 * org may be pointed at any of them); changing one is for its creator or an agent admin.
 *
 *   see    a design system of the person's org
 *   edit   one they created, or any of the org's for an agent admin
 */
import { designSystemRepository } from "../../repositories/index.js";
import { isAgentAdmin } from "../../middleware/agent-acl.js";
import { isPerson, type Principal } from "../principal.js";

export async function see(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await designSystemRepository.findById(id, p.orgId));
}

export async function edit(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const row = await designSystemRepository.findById(id, p.orgId);
  if (!row) return false;
  return p.ids.includes(row.createdBy) || isAgentAdmin(p.userId, p.orgId);
}
