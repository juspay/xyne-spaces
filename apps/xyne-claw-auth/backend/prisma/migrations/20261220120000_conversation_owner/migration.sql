-- Who each conversation belongs to (acl/policies/conversation.ts): one row per conversation id,
-- owned by whoever wrote its first user message. Later writes are checked against it.
CREATE TABLE "conversations" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "conversations_orgId_ownerUserId_idx" ON "conversations"("orgId", "ownerUserId");

-- Backfill: the earliest message of each conversation names its owner and org (user messages
-- first; a conversation with none takes its earliest row).
INSERT INTO "conversations" ("id", "orgId", "ownerUserId", "kind", "createdAt")
SELECT DISTINCT ON (m."conversationId")
    m."conversationId",
    m."orgId",
    m."userId",
    CASE
        WHEN m."conversationId" LIKE 'chat-%' THEN 'direct'
        WHEN m."conversationId" LIKE 'app\_%' THEN 'app'
        WHEN m."conversationId" LIKE 'a2a\_%' THEN 'a2a'
        WHEN m."conversationId" LIKE 'scheduled\_%' THEN 'scheduled'
        WHEN m."conversationId" LIKE 'automation-%' THEN 'automation'
        WHEN m."conversationId" LIKE 'agent-%' THEN 'agent'
        ELSE 'thread'
    END,
    m."createdAt"
FROM "chat_messages" m
ORDER BY m."conversationId", (m."role" <> 'user'), m."createdAt";
