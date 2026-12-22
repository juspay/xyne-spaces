-- What each run is bound to (AgentRun.rootSessionId, canvasConversationId, workspaceId), written
-- with its row; a recovery or capacity retry copies its root's.
ALTER TABLE "agent_runs" ADD COLUMN "rootSessionId" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "canvasConversationId" TEXT;
ALTER TABLE "agent_runs" ADD COLUMN "workspaceId" TEXT;
