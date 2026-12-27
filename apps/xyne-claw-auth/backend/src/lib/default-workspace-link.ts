import type { PrismaClient } from "@prisma/client";

/** Link the Spaces workspace the seed names to its org. No id: nothing changes. A workspace linked to another org stays there. */
export async function linkDefaultWorkspace(
  db: Pick<PrismaClient, "surfaceTenantLink">,
  org: { id: string; name: string },
  workspaceId: string | undefined,
): Promise<void> {
  const surfaceTenantId = (workspaceId ?? "").trim();
  if (!surfaceTenantId) {
    console.log("[seed] SPACES_DEFAULT_WORKSPACE_ID is not set: no Spaces workspace linked");
    return;
  }
  const link = await db.surfaceTenantLink.upsert({
    where: { surfaceType_surfaceTenantId: { surfaceType: "spaces", surfaceTenantId } },
    create: { surfaceType: "spaces", surfaceTenantId, orgId: org.id },
    update: {},
  });
  if (link.orgId !== org.id) {
    console.warn(`[seed] SPACES_DEFAULT_WORKSPACE_ID ${surfaceTenantId} stays linked to another org (${link.orgId})`);
    return;
  }
  console.log(`[seed] Linked Spaces workspace "${surfaceTenantId}" → org "${org.name}"`);
}
