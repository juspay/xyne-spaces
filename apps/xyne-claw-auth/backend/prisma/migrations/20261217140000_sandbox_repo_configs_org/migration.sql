-- Sandbox profiles belong to an org: every row gets the claw org of its Spaces workspace.

-- AlterTable
ALTER TABLE "sandbox_repo_configs" ADD COLUMN     "orgId" TEXT;

-- Backfill: the org of the row's workspace, from connected_surfaces (the Spaces workspace mapping,
-- spaces-sync ensureWorkspaceMapping), else the older surface_tenant_links. A workspace that maps to
-- more than one org is left unmapped rather than guessed.
-- Rows that cannot be mapped keep orgId NULL and are ignored from now on. That includes every row
-- with no workspace (the old built-in overrides shared by all orgs): built-ins fall back to their
-- code version until an org admin changes them for their own org.
WITH "workspaceOrg" AS (
  SELECT "surfaceTenantId" AS "workspaceId", MIN("orgId") AS "orgId"
  FROM "connected_surfaces"
  WHERE "surfaceId" = 'spaces' AND "surfaceTenantId" <> ''
  GROUP BY "surfaceTenantId"
  HAVING COUNT(DISTINCT "orgId") = 1
  UNION ALL
  SELECT l."surfaceTenantId", l."orgId"
  FROM "surface_tenant_links" l
  WHERE l."surfaceType" = 'spaces'
    AND NOT EXISTS (
      SELECT 1 FROM "connected_surfaces" c
      WHERE c."surfaceId" = 'spaces' AND c."surfaceTenantId" = l."surfaceTenantId"
    )
)
UPDATE "sandbox_repo_configs" r
SET "orgId" = w."orgId"
FROM "workspaceOrg" w
WHERE r."workspaceId" IS NOT NULL AND r."workspaceId" = w."workspaceId";

-- DropIndex
DROP INDEX "sandbox_repo_configs_key_key";

-- CreateIndex
CREATE INDEX "sandbox_repo_configs_orgId_idx" ON "sandbox_repo_configs"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "sandbox_repo_configs_orgId_key_key" ON "sandbox_repo_configs"("orgId", "key");

-- AddForeignKey
ALTER TABLE "sandbox_repo_configs" ADD CONSTRAINT "sandbox_repo_configs_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
