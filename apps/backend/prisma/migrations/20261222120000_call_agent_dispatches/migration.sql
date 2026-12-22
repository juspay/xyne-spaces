-- CreateTable
CREATE TABLE "non_zero"."call_agent_dispatches" (
    "workspaceId" TEXT NOT NULL,
    "dispatchId" TEXT NOT NULL,
    "callExternalId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "claimedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "claimableUntil" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "call_agent_dispatches_pkey" PRIMARY KEY ("dispatchId")
);

-- CreateIndex
CREATE INDEX "call_agent_dispatches_workspaceId_createdAt_idx" ON "non_zero"."call_agent_dispatches"("workspaceId", "createdAt");
