-- CreateTable
CREATE TABLE "workflow"."workflow_trigger_drafts" (
    "workspaceId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT,
    "data" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "modifiedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_trigger_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow"."workflow_audit_entries" (
    "workspaceId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "executionId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "actor" TEXT,
    "data" TEXT NOT NULL,

    CONSTRAINT "workflow_audit_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workflow_trigger_drafts_workspaceId_userId_modifiedAt_idx" ON "workflow"."workflow_trigger_drafts"("workspaceId", "userId", "modifiedAt" DESC);

-- CreateIndex
CREATE INDEX "workflow_trigger_drafts_workflowId_userId_modifiedAt_idx" ON "workflow"."workflow_trigger_drafts"("workflowId", "userId", "modifiedAt" DESC);

-- CreateIndex
CREATE INDEX "workflow_audit_entries_executionId_at_idx" ON "workflow"."workflow_audit_entries"("executionId", "at");

-- CreateIndex
CREATE INDEX "workflow_audit_entries_workspaceId_idx" ON "workflow"."workflow_audit_entries"("workspaceId");

