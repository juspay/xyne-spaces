-- AlterTable
ALTER TABLE "workflow"."workflow_execution_states" ADD COLUMN     "workflowVersion" INTEGER;

-- CreateTable
CREATE TABLE "workflow"."workflow_versions" (
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "title" TEXT,
    "config" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "submittedBy" TEXT,
    "rejectReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("workflowId","version")
);

-- CreateIndex
CREATE INDEX "workflow_versions_workspaceId_status_idx" ON "workflow"."workflow_versions"("workspaceId", "status");

-- One live and one editable version per workflow. The workflow package relies on both.
CREATE UNIQUE INDEX "workflow_versions_one_live" ON "workflow"."workflow_versions"("workflowId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "workflow_versions_one_editable" ON "workflow"."workflow_versions"("workflowId") WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'REJECTED');

-- Every SDK workflow's definition becomes its version 1, and that is the live one. "context" is left as it is, for a rollback.
INSERT INTO "workflow"."workflow_versions" ("workspaceId", "workflowId", "version", "status", "config", "publishedAt", "updatedAt")
SELECT "workspaceId", "id", 1, 'ACTIVE', COALESCE("context", '{}'), "updatedAt", "updatedAt"
FROM "public"."workflows"
WHERE "workflowType" = 'Workflow';

-- A workflow is on, off or deleted; the rest is its version's.
UPDATE "public"."workflows" SET "status" = 'DISABLED' WHERE "workflowType" = 'Workflow' AND "status" NOT IN ('ACTIVE', 'DISABLED', 'ARCHIVED');

-- Every run so far is on version 1.
UPDATE "workflow"."workflow_execution_states" AS s SET "workflowVersion" = 1
FROM "workflow"."workflow_executions" AS e
WHERE e."id" = s."workflowExecutionId" AND e."workflowType" = 'Workflow';
