-- Who each conversation belongs to (acl/policies/conversation.ts): one row per conversation id,
-- owned by whoever wrote its first user message. Later writes are checked against it.
CREATE TABLE "conversations" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    -- The agent whose own runs hold it, when the owner is "agent"; null for a person's.
    "agentSlug" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "conversations_orgId_ownerUserId_idx" ON "conversations"("orgId", "ownerUserId");

-- Backfill: the earliest message of each conversation names its owner and org (user messages
-- first; a conversation with none takes its earliest row). Branch suffixes
-- (`<id>__branch__<msg>`) are stripped as baseConversationId does. The kind is the id's form, as
-- lib/conversation-kind.ts conversationKind reads it.
INSERT INTO "conversations" ("id", "orgId", "ownerUserId", "kind", "agentSlug", "createdAt")
SELECT DISTINCT ON (s."id")
    s."id",
    s."orgId",
    s."userId",
    CASE
        WHEN s."id" LIKE 'chat-%' THEN 'direct'
        WHEN s."id" LIKE 'app\_%' THEN 'app'
        WHEN s."id" LIKE 'a2a\_%' THEN 'a2a'
        WHEN s."id" LIKE 'scheduled\_%' THEN 'scheduled'
        WHEN s."id" LIKE 'automation-%' THEN 'automation'
        WHEN s."id" LIKE 'agent-%' THEN 'agent'
        WHEN s."id" ~ '^c[a-z0-9]{24}$' OR s."id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN 'thread'
        ELSE 'other'
    END,
    CASE WHEN s."userId" = 'agent' THEN s."agentSlug" END,
    s."createdAt"
FROM (
    SELECT btrim(split_part(m."conversationId", '__branch__', 1)) AS "id", m."orgId", m."userId", m."agentSlug", m."role", m."createdAt"
    FROM "chat_messages" m
    WHERE m."userId" <> ''
) s
WHERE s."id" <> ''
ORDER BY s."id", (s."role" <> 'user'), s."createdAt"
ON CONFLICT ("id") DO NOTHING;
