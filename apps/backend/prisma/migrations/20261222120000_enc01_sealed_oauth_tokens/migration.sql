-- ENC-01: the sealed OAuth token columns. Additive and nullable: nothing is rewritten.
-- IF NOT EXISTS: a database that already ran the earlier 20261219120000_external_source_sealed_oauth_tokens
-- (OAuth2-via-gateway branch) still applies this one.

-- A desk Gmail mailbox's OAuth tokens, sealed (UNREADABLE_PRISMA_COLUMNS: ExternalSource.accessToken, refreshToken).
-- They come back from Google's token endpoint through the egress gateway as workspace-DEK values the backend never
-- reads, and go out the same way (an Authorization header's parts, opened inside the seal). Written on connect (which
-- requires both) and on every refresh; `credentials` keeps only the mailbox's email. Nullable: external_sources also
-- holds Slack, WhatsApp, Jira and other sources, which do not use these columns.
ALTER TABLE "workflow"."external_sources" ADD COLUMN IF NOT EXISTS "accessToken" TEXT;
ALTER TABLE "workflow"."external_sources" ADD COLUMN IF NOT EXISTS "refreshToken" TEXT;
