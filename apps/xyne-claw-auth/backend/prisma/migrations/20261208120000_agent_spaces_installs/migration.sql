-- A Claw agent added to one Spaces workspace (its app and AGENT bot there), so claw-auth always
-- names the workspace and bot when it calls Spaces.
CREATE TABLE "agent_spaces_installs" (
    "agentId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "botUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_spaces_installs_pkey" PRIMARY KEY ("agentId","workspaceId")
);

CREATE INDEX "agent_spaces_installs_workspaceId_idx" ON "agent_spaces_installs"("workspaceId");

ALTER TABLE "agent_spaces_installs" ADD CONSTRAINT "agent_spaces_installs_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
