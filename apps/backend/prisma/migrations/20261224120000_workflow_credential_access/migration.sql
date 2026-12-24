-- AlterTable
ALTER TABLE "workflow"."workflow_credentials" ADD COLUMN "ownerId" TEXT;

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
