-- Where a run's result goes and is saved, and which result was taken for it (the first one; agentRunRepository.takeResult).
ALTER TABLE "agent_runs" ADD COLUMN "callbackUrl" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "resultKey" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "resultStatus" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "resultTakenAt" TIMESTAMP(3);

-- The runs still running, looked up every two minutes (services/unfinished-runs.ts).
-- PROD APPLY NOTE: this locks writes to agent_runs while it builds. On the live table run this
-- variant first, as a statement of its own; the one below then does nothing:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "agent_runs_status_startedAt_idx" ON "agent_runs" ("status", "startedAt");
CREATE INDEX IF NOT EXISTS "agent_runs_status_startedAt_idx" ON "agent_runs" ("status", "startedAt");
