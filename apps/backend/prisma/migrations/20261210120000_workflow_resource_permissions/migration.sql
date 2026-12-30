-- Per-resource roles for SDK workflows and folders (workflowsV2): owner / editor / viewer,
-- plus workspace-wide visibility. Mirrors xyne-search's sdk_resource_permissions; role and
-- resourceType are TEXT (no new enums).

-- CreateTable
CREATE TABLE "public"."sdk_resource_permissions" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'viewer',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sdk_resource_permissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sdk_resource_permissions_userId_resourceType_resourceId_key" ON "public"."sdk_resource_permissions"("userId", "resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "sdk_resource_permissions_resourceType_resourceId_idx" ON "public"."sdk_resource_permissions"("resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "sdk_resource_permissions_userId_idx" ON "public"."sdk_resource_permissions"("userId");

-- CreateIndex
CREATE INDEX "sdk_resource_permissions_workspaceId_idx" ON "public"."sdk_resource_permissions"("workspaceId");

-- AlterTable
ALTER TABLE "public"."workflows" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "workflow"."workflow_folders" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: everything that exists before roles were introduced has no owner row, so it stays
-- visible to the whole workspace. Only SDK workflows; legacy automations do not use this model.
UPDATE "public"."workflows" SET "isPublic" = true WHERE "workflowType" = 'Workflow';
UPDATE "workflow"."workflow_folders" SET "isPublic" = true;
