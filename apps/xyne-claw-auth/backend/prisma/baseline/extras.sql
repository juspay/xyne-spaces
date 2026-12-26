DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agents_delegationTier_check') THEN
    ALTER TABLE "agents"
      ADD CONSTRAINT "agents_delegationTier_check"
      CHECK ("delegationTier" IN ('standard', 'orchestrator'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'agent_delegation_grants_status_check') THEN
    ALTER TABLE "agent_delegation_grants"
      ADD CONSTRAINT "agent_delegation_grants_status_check"
      CHECK ("status" IN ('pending', 'approved', 'rejected'));
  END IF;
END
$$;

-- One pending skill_update proposal per (skill, proposer).
CREATE UNIQUE INDEX IF NOT EXISTS "agent_requests_pending_skill_update_uniq"
  ON "agent_requests" ("skillId", "requesterId")
  WHERE "requestType" = 'skill_update' AND "status" = 'pending';

-- One default agent per messaging account.
CREATE UNIQUE INDEX IF NOT EXISTS "surface_agents_one_default_per_channel_account"
  ON "surface_agents" ("surfaceId", "surfaceTenantId")
  WHERE "surfaceTenantId" LIKE 'acct\_%';
