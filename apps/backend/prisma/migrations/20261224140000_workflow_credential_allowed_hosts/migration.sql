-- The hosts a workflow credential's secret may be sent to. The list is also sealed into the
-- secret itself, which is what the encryption service enforces; existing rows get theirs from the
-- credential backfill (POST /workflows-v2/maintenance/backfill-credentials).
ALTER TABLE "workflow"."workflow_credentials" ADD COLUMN "allowedHosts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
