import type { Request } from "express";
import { prisma } from "../db.js";
import { getOrgId } from "../middleware/agent-acl.js";

export interface AdminOrgScope {
  allOrgs: boolean;
  orgId: string | undefined;
}

/**
 * The org an admin view reads: always the requester's own. Admins are per org (agent-acl.ts
 * orgAdmins), so no admin reads every org; `?orgScope=all` is ignored. `allOrgs` stays in the
 * shape for the callers, always false.
 */
export function getAdminOrgScope(req: Request, _endpoint: string, _allowAll = true): AdminOrgScope {
  return { allOrgs: false, orgId: getOrgId(req) };
}

export async function getOrgNameMap(orgIds: Iterable<string | null | undefined>): Promise<Map<string, string>> {
  const ids = Array.from(new Set(Array.from(orgIds).filter((id): id is string => Boolean(id))));
  if (ids.length === 0) return new Map();
  const orgs = await prisma.organization.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  });
  return new Map(orgs.map((org) => [org.id, org.name]));
}

export function withOrgLabel<T extends { orgId?: string | null }>(
  row: T,
  orgNames: Map<string, string>,
): T & { orgName?: string | null } {
  return {
    ...row,
    orgName: row.orgId ? (orgNames.get(row.orgId) ?? row.orgId) : null,
  };
}
