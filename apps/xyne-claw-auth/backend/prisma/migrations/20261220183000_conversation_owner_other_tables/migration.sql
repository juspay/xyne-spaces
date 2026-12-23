-- Owners for conversation ids that have no chat message (20261220120000 backfilled only those in
-- chat_messages): runs, artifacts, per-person meta, project items, design systems, shares,
-- scheduled jobs, comments and loop runs name their conversation too. Without a row, the first
-- person to name such an id would claim it (acl/policies/conversation.ts). The earliest row of a
-- person wins over the agent's own runs (user "agent"); ids already owned are left alone. Branch
-- suffixes (`<id>__branch__<msg>`) are stripped as baseConversationId does. The kind is the id's form,
-- as lib/conversation-kind.ts conversationKind reads it.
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
    s."at"
FROM (
    SELECT btrim(split_part(c."conversationId", '__branch__', 1)) AS "id", c."orgId", c."userId", c."agentSlug", c."at"
    FROM (
        SELECT "conversationId", "orgId", "userId", "agentSlug", "startedAt" AS "at" FROM "agent_runs"
        UNION ALL SELECT "conversationId", "orgId", "createdByUserId", NULL, "createdAt" FROM "conversation_artifacts"
        UNION ALL SELECT "conversationId", "orgId", "userId", NULL, "createdAt" FROM "chat_conversation_meta"
        UNION ALL SELECT "conversationId", "orgId", "userId", NULL, "createdAt" FROM "chat_project_items"
        UNION ALL SELECT "conversationId", "orgId", "setByUserId", NULL, "createdAt" FROM "chat_conversation_design_systems"
        UNION ALL SELECT "conversationId", "orgId", "ownerUserId", NULL, "createdAt" FROM "design_artifact_shares"
        UNION ALL SELECT "conversationId", "orgId", "userId", "agentSlug", "createdAt" FROM "scheduled_jobs"
        UNION ALL SELECT "conversationId", "orgId", "userId", NULL, "createdAt" FROM "artifact_comments"
        UNION ALL SELECT "conversationId", "orgId", "userId", NULL, "createdAt" FROM "artifact_app_agent_runs"
        UNION ALL SELECT "conversationId", "orgId", "userId", NULL, "createdAt" FROM "loop_sequence_runs"
    ) c
    WHERE c."conversationId" IS NOT NULL AND c."userId" <> ''
) s
WHERE s."id" <> ''
ORDER BY s."id", (s."userId" = 'agent'), s."at"
ON CONFLICT ("id") DO NOTHING;
