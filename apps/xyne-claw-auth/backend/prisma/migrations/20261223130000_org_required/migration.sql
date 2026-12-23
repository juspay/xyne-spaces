-- Every row of these tables belongs to an org. Stops, changing nothing, while any row has none.
DO $$
DECLARE
  target TEXT;
  col TEXT;
  null_count BIGINT;
BEGIN
  FOR target, col IN VALUES
    ('chat_attachments', 'orgId'),
    ('global_mcp_credentials', 'orgId'),
    ('gateway_service_requests', 'org_id'),
    ('sandbox_repo_configs', 'orgId')
  LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE %I IS NULL', target, col) INTO null_count;
    IF null_count > 0 THEN
      RAISE EXCEPTION '%: % rows have no org. Give them one or delete them, then rerun this migration.', target, null_count;
    END IF;
  END LOOP;
END $$;

ALTER TABLE "chat_attachments" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "global_mcp_credentials" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "gateway_service_requests" ALTER COLUMN "org_id" SET NOT NULL;
ALTER TABLE "sandbox_repo_configs" ALTER COLUMN "orgId" SET NOT NULL;

-- It covered the rows with no org.
DROP INDEX IF EXISTS "global_mcp_credentials_mcpServerId_default_key";
