-- The org each chat attachment belongs to (acl/models/conversation.ts scopes every query by it).
ALTER TABLE "chat_attachments" ADD COLUMN "orgId" TEXT;

-- Backfill, most specific first: the message the attachment is linked to (the org it was sent
-- in), else the uploader's user row (their home org), else the Spaces identity the id was stored
-- under, only when that id names exactly one org. Rows still null had no resolvable org; the ACL
-- never matches them.
UPDATE "chat_attachments" a
SET "orgId" = m."orgId"
FROM "chat_messages" m
WHERE a."orgId" IS NULL AND m."id" = a."chatMessageId";

UPDATE "chat_attachments" a
SET "orgId" = u."orgId"
FROM "users" u
WHERE a."orgId" IS NULL AND u."id" = a."uploaderUserId";

UPDATE "chat_attachments" a
SET "orgId" = i."orgId"
FROM (
    SELECT "surfaceUserId", MIN("orgId") AS "orgId"
    FROM "user_surface_identities"
    WHERE "surfaceId" = 'spaces' AND "status" = 'ACTIVE'
    GROUP BY "surfaceUserId"
    HAVING COUNT(DISTINCT "orgId") = 1
) i
WHERE a."orgId" IS NULL AND i."surfaceUserId" = a."uploaderUserId";

CREATE INDEX "chat_attachments_orgId_idx" ON "chat_attachments"("orgId");
