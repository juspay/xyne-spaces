-- Per-credential workflow allow-lists for SDK workflow credentials (workflowsV2). A workflow may use
-- a credential only when workflow_credential_access has a row for the pair: no row, no access, and a
-- credential with no rows is usable by no workflow.

-- CreateTable
CREATE TABLE "workflow"."workflow_credential_access" (
    "workspaceId" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workflow_credential_access_pkey" PRIMARY KEY ("credentialId","workflowId")
);

-- CreateIndex
CREATE INDEX "workflow_credential_access_workflowId_idx" ON "workflow"."workflow_credential_access"("workflowId");

-- CreateIndex
CREATE INDEX "workflow_credential_access_workspaceId_idx" ON "workflow"."workflow_credential_access"("workspaceId");

-- Backfill: every credential that exists before allow-lists is allowed for every SDK workflow of its
-- workspace (archived ones too), so no workflow loses a credential it could use before.
INSERT INTO "workflow"."workflow_credential_access" ("workspaceId", "credentialId", "workflowId", "createdAt")
SELECT c."workspaceId", c."id", w."id", CURRENT_TIMESTAMP
FROM "workflow"."workflow_credentials" c
JOIN "public"."workflows" w ON w."workspaceId" = c."workspaceId" AND w."workflowType" = 'Workflow';
