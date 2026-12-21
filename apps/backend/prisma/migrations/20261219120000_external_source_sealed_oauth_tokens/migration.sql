-- A source's OAuth tokens, sealed (UNREADABLE_PRISMA_COLUMNS: ExternalSource.accessToken, refreshToken): they come back
-- from the provider's token endpoint through the egress gateway as workspace-DEK values the backend never reads, and go
-- out the same way (an Authorization header's parts, opened inside the seal). Null until a source's tokens move here;
-- until then they stay in `credentials`.
ALTER TABLE "workflow"."external_sources" ADD COLUMN "accessToken" TEXT;
ALTER TABLE "workflow"."external_sources" ADD COLUMN "refreshToken" TEXT;
