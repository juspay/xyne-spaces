-- LLM endpoints an org admin approved for their org (lib/llm-endpoints.ts).
CREATE TABLE "llm_endpoints" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requestedByUserId" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "llm_endpoints_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "llm_endpoints_orgId_status_idx" ON "llm_endpoints"("orgId", "status");

CREATE UNIQUE INDEX "llm_endpoints_orgId_origin_key" ON "llm_endpoints"("orgId", "origin");

ALTER TABLE "llm_endpoints" ADD CONSTRAINT "llm_endpoints_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TYPE "AgentAuditEvent" ADD VALUE 'LLM_ENDPOINT_REQUESTED';
ALTER TYPE "AgentAuditEvent" ADD VALUE 'LLM_ENDPOINT_APPROVED';
ALTER TYPE "AgentAuditEvent" ADD VALUE 'LLM_ENDPOINT_REJECTED';
