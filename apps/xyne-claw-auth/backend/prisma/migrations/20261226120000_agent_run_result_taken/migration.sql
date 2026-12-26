-- Where a run's result goes and is saved, and which result was taken for it (the first one; agentRunRepository.takeResult).
ALTER TABLE "agent_runs" ADD COLUMN "callbackUrl" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "resultKey" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "resultStatus" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "resultTakenAt" TIMESTAMP(3);
