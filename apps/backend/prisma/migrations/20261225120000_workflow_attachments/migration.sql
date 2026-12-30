-- Files stored for SDK workflows (workflowsV2), and what uses each: a workflow (executionId null), or
-- one of its runs. A caller may open or use a file only through one of those
-- (src/workflowsV2/attachmentAccess.ts). Files stored before these tables have no row and keep the
-- workspace check they had.

-- CreateTable
CREATE TABLE "workflow"."workflow_attachments" (
    "id" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "uploadedByUserId" TEXT,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workflow"."workflow_attachment_links" (
    "id" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "executionId" TEXT,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workflow_attachment_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workflow_attachments_handle_key" ON "workflow"."workflow_attachments"("handle");

-- CreateIndex
CREATE INDEX "workflow_attachments_workspaceId_idx" ON "workflow"."workflow_attachments"("workspaceId");

-- CreateIndex
CREATE INDEX "workflow_attachment_links_attachmentId_idx" ON "workflow"."workflow_attachment_links"("attachmentId");

-- CreateIndex
CREATE INDEX "workflow_attachment_links_executionId_idx" ON "workflow"."workflow_attachment_links"("executionId");

-- CreateIndex
CREATE INDEX "workflow_attachment_links_workflowId_idx" ON "workflow"."workflow_attachment_links"("workflowId");

-- CreateIndex
CREATE INDEX "workflow_attachment_links_workspaceId_idx" ON "workflow"."workflow_attachment_links"("workspaceId");
