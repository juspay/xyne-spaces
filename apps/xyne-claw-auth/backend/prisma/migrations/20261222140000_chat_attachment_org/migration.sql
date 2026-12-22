-- The org each chat attachment belongs to (acl/models/conversation.ts scopes every query by it).
ALTER TABLE "chat_attachments" ADD COLUMN "orgId" TEXT;
CREATE INDEX "chat_attachments_orgId_idx" ON "chat_attachments"("orgId");
