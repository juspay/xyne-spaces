-- The keys of deleted conversations that still have to go at the vault.
CREATE TABLE "conversation_key_deletions" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "agentSlug" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_key_deletions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "conversation_key_deletions_orgId_userId_agentId_conversatio_key" ON "conversation_key_deletions"("orgId", "userId", "agentId", "conversationId");
CREATE INDEX "conversation_key_deletions_nextTryAt_idx" ON "conversation_key_deletions"("nextTryAt");
