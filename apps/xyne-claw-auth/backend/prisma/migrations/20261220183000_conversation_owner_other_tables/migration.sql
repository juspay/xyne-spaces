-- Owners for conversation ids that have no chat message (20261220120000 backfilled only those in
-- chat_messages): runs, artifacts, per-person meta, project items, design systems, shares,
-- scheduled jobs, comments and loop runs name their conversation too. Without a row, the first
-- person to name such an id would claim it (acl/policies/conversation.ts). The earliest row of a
-- person wins over the agent's own runs (user "agent"); ids already owned are left alone. Branch
-- suffixes (`<id>__branch__<msg>`) are stripped as baseConversationId does.
INSERT INTO "conversations" ("id", "orgId", "ownerUserId", "kind", "createdAt")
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
        ELSE 'thread'
    END,
    s."at"
FROM (
    SELECT btrim(split_part(c."conversationId", '__branch__', 1)) AS "id", c."orgId", c."userId", c."at"
    FROM (
        SELECT "conversationId", "orgId", "userId", "startedAt" AS "at" FROM "agent_runs"
        UNION ALL SELECT "conversationId", "orgId", "createdByUserId", "createdAt" FROM "conversation_artifacts"
        UNION ALL SELECT "conversationId", "orgId", "userId", "createdAt" FROM "chat_conversation_meta"
        UNION ALL SELECT "conversationId", "orgId", "userId", "createdAt" FROM "chat_project_items"
        UNION ALL SELECT "conversationId", "orgId", "setByUserId", "createdAt" FROM "chat_conversation_design_systems"
        UNION ALL SELECT "conversationId", "orgId", "ownerUserId", "createdAt" FROM "design_artifact_shares"
        UNION ALL SELECT "conversationId", "orgId", "userId", "createdAt" FROM "scheduled_jobs"
        UNION ALL SELECT "conversationId", "orgId", "userId", "createdAt" FROM "artifact_comments"
        UNION ALL SELECT "conversationId", "orgId", "userId", "createdAt" FROM "artifact_app_agent_runs"
        UNION ALL SELECT "conversationId", "orgId", "userId", "createdAt" FROM "loop_sequence_runs"
    ) c
    WHERE c."conversationId" IS NOT NULL AND c."userId" <> ''
) s
WHERE s."id" <> ''
ORDER BY s."id", (s."userId" = 'agent'), s."at"
ON CONFLICT ("id") DO NOTHING;
