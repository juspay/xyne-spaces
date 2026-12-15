-- The profile of a generated sandbox environment as it was approved. The
-- template rule reads what that environment's disk holds from here, so a
-- later save of the row cannot make the record smaller. Written only by the
-- approval of a request; NULL for every other row.
ALTER TABLE "sandbox_repo_configs" ADD COLUMN "approvedConfig" JSONB;
