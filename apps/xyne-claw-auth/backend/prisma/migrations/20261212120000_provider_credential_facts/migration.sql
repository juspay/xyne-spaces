-- Non-secret facts about each sealed model credential, written by the data plane (it opens the key;
-- claw-auth does not).
ALTER TABLE "user_provider_credentials" ADD COLUMN "facts" JSONB;
ALTER TABLE "agent_provider_credentials" ADD COLUMN "facts" JSONB;
ALTER TABLE "shared_provider_credentials" ADD COLUMN "facts" JSONB;
