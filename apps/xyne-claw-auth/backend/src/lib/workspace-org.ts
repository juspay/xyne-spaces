import { prisma } from "../db.js";

/**
 * The claw org a Spaces workspace belongs to: its Spaces mapping (connected_surfaces, written by
 * spaces-sync), else the older surface_tenant_links. A workspace mapped to two orgs has none.
 */
export async function workspaceOrgId(workspaceId: string): Promise<string | null> {
  const mapped = await prisma.connectedSurface.findMany({
    where: { surfaceId: "spaces", surfaceTenantId: workspaceId },
    select: { orgId: true },
    take: 10,
  });
  const orgIds = [...new Set(mapped.map((row) => row.orgId))];
  if (orgIds.length > 0) return orgIds.length === 1 ? orgIds[0]! : null;
  const link = await prisma.surfaceTenantLink.findUnique({
    where: { surfaceType_surfaceTenantId: { surfaceType: "spaces", surfaceTenantId: workspaceId } },
    select: { orgId: true },
  });
  return link?.orgId ?? null;
}
