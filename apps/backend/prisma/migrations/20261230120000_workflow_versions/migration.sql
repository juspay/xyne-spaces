-- AlterTable
ALTER TABLE "workflow"."workflow_execution_states" ADD COLUMN     "workflowVersion" INTEGER;

-- CreateTable
CREATE TABLE "workflow"."workflow_versions" (
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT,
    "config" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "workflow_versions_pkey" PRIMARY KEY ("workflowId","version")
);

-- CreateIndex
CREATE INDEX "workflow_versions_workspaceId_idx" ON "workflow"."workflow_versions"("workspaceId");
