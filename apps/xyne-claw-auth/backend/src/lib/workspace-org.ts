import { prisma } from "../db.js";

/**
 * The claw org a Spaces workspace belongs to: its Spaces mapping (connected_surfaces, written by
 * spaces-sync), else the older surface_tenant_links, else the org its members' active Spaces
 * identities are in (a workspace spaces-sync never mapped). A workspace that points at two orgs
 * has none.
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
  if (link) return link.orgId;
  const member = { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, status: "ACTIVE" as const };
  const one = await prisma.userSurfaceIdentity.findFirst({ where: member, select: { orgId: true } });
  if (!one) return null;
  const other = await prisma.userSurfaceIdentity.findFirst({ where: { ...member, orgId: { not: one.orgId } }, select: { id: true } });
  return other ? null : one.orgId;
}
