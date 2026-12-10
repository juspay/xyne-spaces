-- Whether an org's admins may approve custom LLM endpoints (lib/llm-endpoints.ts). Off by default;
-- orgs that already approved one keep them on, so nothing they use stops on deploy.
ALTER TABLE "organizations" ADD COLUMN "customLlmEndpoints" BOOLEAN NOT NULL DEFAULT false;

UPDATE "organizations" SET "customLlmEndpoints" = true
WHERE "id" IN (SELECT DISTINCT "orgId" FROM "llm_endpoints" WHERE "status" = 'approved');

ALTER TYPE "AgentAuditEvent" ADD VALUE 'LLM_CUSTOM_ENDPOINTS_ON';
ALTER TYPE "AgentAuditEvent" ADD VALUE 'LLM_CUSTOM_ENDPOINTS_OFF';
