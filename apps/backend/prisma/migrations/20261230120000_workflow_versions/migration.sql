-- AlterTable
ALTER TABLE "workflow"."workflow_execution_states" ADD COLUMN     "testConfig" TEXT,
ADD COLUMN     "workflowVersion" INTEGER;

-- CreateTable
CREATE TABLE "workflow"."workflow_versions" (
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "title" TEXT,
    "config" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "events" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("workflowId","version")
);

-- CreateIndex
CREATE INDEX "workflow_versions_workspaceId_status_idx" ON "workflow"."workflow_versions"("workspaceId", "status");

-- One live and one editable version per workflow. The workflow package relies on both.
CREATE UNIQUE INDEX "workflow_versions_one_live" ON "workflow"."workflow_versions"("workflowId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "workflow_versions_one_editable" ON "workflow"."workflow_versions"("workflowId") WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'REJECTED');

-- Every SDK workflow's definition becomes its version 1: live if the workflow is on, else still editable in the state it
-- was in. "context" is left as it is, for a rollback.
INSERT INTO "workflow"."workflow_versions" ("workspaceId", "workflowId", "version", "status", "config", "publishedAt", "events", "revision", "updatedAt")
SELECT "workspaceId", "id", 1,
    CASE WHEN "status" IN ('ACTIVE', 'PENDING_APPROVAL', 'REJECTED') THEN "status" ELSE 'DRAFT' END,
    COALESCE("context", '{}'),
    CASE WHEN "status" = 'ACTIVE' THEN "updatedAt" END,
    -- Who submitted it was never recorded; when is what the review queue shows.
    CASE WHEN "status" = 'PENDING_APPROVAL'
        THEN '[{"kind":"submitted","at":' || floor(extract(epoch FROM "updatedAt") * 1000)::bigint || ',"actor":null}]'
        ELSE '[]' END,
    1, "updatedAt"
FROM "public"."workflows"
WHERE "workflowType" = 'Workflow';

-- A workflow is on, off or deleted; the rest is its version's.
UPDATE "public"."workflows" SET "status" = 'DISABLED' WHERE "workflowType" = 'Workflow' AND "status" NOT IN ('ACTIVE', 'DISABLED', 'ARCHIVED');

-- Every run so far is on version 1. A scheduled one takes its version when it starts.
UPDATE "workflow"."workflow_execution_states" AS s SET "workflowVersion" = 1
FROM "workflow"."workflow_executions" AS e
WHERE e."id" = s."workflowExecutionId" AND e."workflowType" = 'Workflow' AND e."status" <> 'SCHEDULED';
