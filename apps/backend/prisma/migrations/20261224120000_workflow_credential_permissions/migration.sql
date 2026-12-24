-- Per-credential roles for SDK workflow credentials (workflowsV2), in sdk_resource_permissions with
-- resourceType 'credential' and resourceId '<workspaceId>:<name>'. A credential nobody holds a role
-- on is hidden unless it is public.

-- AlterTable
ALTER TABLE "workflow"."workflow_credentials" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: credentials that exist before roles were introduced have no owner row, so they stay
-- visible and usable to the whole workspace (managed by workspace admins), as workflows and folders.
UPDATE "workflow"."workflow_credentials" SET "isPublic" = true;
