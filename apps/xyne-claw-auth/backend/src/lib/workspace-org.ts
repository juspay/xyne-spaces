import { prisma } from "../db.js";

/**
 * The claw org a Spaces workspace belongs to, as stored: its Spaces mapping (connected_surfaces,
 * lib/spaces-mapping.ts) when ACTIVE, else the older surface_tenant_links when it has no mapping
 * at all. An INACTIVE mapping has none (it is never overridden by an older link), and so does a
 * workspace mapped to none, or to two orgs.
 */
export async function workspaceOrgId(workspaceId: string): Promise<string | null> {
  const mapped = await prisma.connectedSurface.findMany({
    where: { surfaceId: "spaces", surfaceTenantId: workspaceId },
    select: { orgId: true, status: true },
    take: 10,
  });
  if (mapped.length > 0) {
    if (mapped.some((row) => row.status !== "ACTIVE")) return null;
    const orgIds = [...new Set(mapped.map((row) => row.orgId))];
    return orgIds.length === 1 ? orgIds[0]! : null;
  }
  const link = await prisma.surfaceTenantLink.findUnique({
    where: { surfaceType_surfaceTenantId: { surfaceType: "spaces", surfaceTenantId: workspaceId } },
    select: { orgId: true },
  });
  return link?.orgId ?? null;
}
