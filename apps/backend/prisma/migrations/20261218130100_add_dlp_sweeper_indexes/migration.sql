-- DLP sweeper and backfill read each scanned table by workspace in creation order
-- (bypassAcl/dlpServices.ts listDlpRowsToScan). Tickets already have such an index.
-- Built CONCURRENTLY: these are large, busy tables and a plain CREATE INDEX blocks writes.
-- Run this migration on its own; it can be applied after the DLP tables migration at any time
-- (the sweeper works without these indexes, only slower).

-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "messages_workspaceId_createdAt_messageId_idx" ON "public"."messages"("workspaceId", "createdAt", "messageId");

-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "emails_workspaceId_createdAt_id_idx" ON "public"."emails"("workspaceId", "createdAt", "id");

-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "form_entity_values_workspaceId_createdAt_id_idx" ON "public"."form_entity_values"("workspaceId", "createdAt", "id");

-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ticket_activities_workspaceId_timestamp_id_idx" ON "public"."ticket_activities"("workspaceId", "timestamp", "id");
