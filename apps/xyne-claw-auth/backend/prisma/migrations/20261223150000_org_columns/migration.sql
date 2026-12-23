-- Agent grants, the audit log, agent chains, evals and artifact apps name their org. A row takes the org of the
-- agent or person behind it. Stops, changing nothing, while a row has neither: delete those rows,
-- then run `prisma migrate resolve --rolled-back 20261223150000_org_columns` and deploy again.
ALTER TABLE "agent_delegation_grants" ADD COLUMN "orgId" TEXT;
ALTER TABLE "agent_audit_logs" ADD COLUMN "orgId" TEXT;
ALTER TABLE "agent_chain_workflows" ADD COLUMN "orgId" TEXT;
ALTER TABLE "channel_agent_chain_bindings" ADD COLUMN "orgId" TEXT;
ALTER TABLE "eval_folders" ADD COLUMN "orgId" TEXT;
ALTER TABLE "eval_judges" ADD COLUMN "orgId" TEXT;
ALTER TABLE "artifact_apps" ADD COLUMN "orgId" TEXT;
ALTER TABLE "artifact_app_records" ADD COLUMN "orgId" TEXT;

UPDATE "agent_delegation_grants" t SET "orgId" = a."orgId" FROM "agents" a WHERE a."id" = t."callerAgentId";
UPDATE "agent_audit_logs" t SET "orgId" = u."orgId" FROM "users" u WHERE u."id" = t."actorUserId";
UPDATE "agent_chain_workflows" t SET "orgId" = u."orgId" FROM "users" u WHERE u."id" = t."createdByUserId";
UPDATE "channel_agent_chain_bindings" t SET "orgId" = w."orgId" FROM "agent_chain_workflows" w WHERE w."id" = t."workflowId";
UPDATE "eval_folders" t SET "orgId" = u."orgId" FROM "users" u WHERE u."id" = t."createdBy";
UPDATE "eval_judges" t SET "orgId" = u."orgId" FROM "users" u WHERE u."id" = t."createdBy";
UPDATE "artifact_apps" t SET "orgId" = u."orgId" FROM "users" u WHERE u."id" = t."ownerUserId";
UPDATE "artifact_app_records" t SET "orgId" = a."orgId" FROM "artifact_apps" a WHERE a."id" = t."appId";

DO $$
DECLARE
  target TEXT;
  null_count BIGINT;
BEGIN
  FOREACH target IN ARRAY ARRAY['agent_delegation_grants', 'agent_audit_logs', 'agent_chain_workflows', 'channel_agent_chain_bindings', 'eval_folders', 'eval_judges', 'artifact_apps', 'artifact_app_records'] LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE "orgId" IS NULL', target) INTO null_count;
    IF null_count > 0 THEN
      RAISE EXCEPTION '%: % rows have no org. Delete them, run prisma migrate resolve --rolled-back 20261223150000_org_columns, then deploy again.', target, null_count;
    END IF;
  END LOOP;
END $$;

ALTER TABLE "agent_delegation_grants" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "agent_audit_logs" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "agent_chain_workflows" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "channel_agent_chain_bindings" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "eval_folders" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "eval_judges" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "artifact_apps" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "artifact_app_records" ALTER COLUMN "orgId" SET NOT NULL;

-- Keys that were one per deployment are one per org.
DROP INDEX "agent_chain_workflows_agentTriggerSlug_key";
CREATE UNIQUE INDEX "agent_chain_workflows_orgId_agentTriggerSlug_key" ON "agent_chain_workflows"("orgId", "agentTriggerSlug");
-- A constraint where the migrations made it, an index with Prisma's shortened name where the baseline did.
ALTER TABLE "channel_agent_chain_bindings" DROP CONSTRAINT IF EXISTS "channel_agent_chain_bindings_channelId_entryAgentSlug_userId_key";
DROP INDEX IF EXISTS "channel_agent_chain_bindings_channelId_entryAgentSlug_userI_key";
CREATE UNIQUE INDEX "channel_agent_chain_bindings_orgId_channelId_entryAgentSlug_key" ON "channel_agent_chain_bindings"("orgId", "channelId", "entryAgentSlug", "userId");

DROP INDEX "eval_folders_sourceChannelId_idx";
CREATE INDEX "eval_folders_orgId_sourceChannelId_idx" ON "eval_folders"("orgId", "sourceChannelId");
CREATE INDEX "eval_judges_orgId_idx" ON "eval_judges"("orgId");
CREATE INDEX "agent_delegation_grants_orgId_status_idx" ON "agent_delegation_grants"("orgId", "status");
CREATE INDEX "agent_audit_logs_orgId_createdAt_idx" ON "agent_audit_logs"("orgId", "createdAt");
CREATE INDEX "artifact_apps_orgId_idx" ON "artifact_apps"("orgId");
CREATE INDEX "artifact_app_records_orgId_idx" ON "artifact_app_records"("orgId");
