-- Every shared provider credential belongs to one org and one owner: its key is sealed by the
-- vault (xyne-claw-encryption) under both. A new deployment: there are no rows without them.
ALTER TABLE "shared_provider_credentials" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "shared_provider_credentials" ALTER COLUMN "ownerUserId" SET NOT NULL;
