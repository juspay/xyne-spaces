-- Requests for a sandbox environment, for a change of an existing profile, or for a git org's new token, each waiting
-- for another admin of its own org. Only the queue is here: what an approval writes (the profile, the files, the git
-- org tokens) is the vault's, not claw-auth's.

-- CreateTable
CREATE TABLE "sandbox_repo_config_requests" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "workspace_id" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requested_by_user_id" TEXT NOT NULL,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_note" TEXT,
    "files" JSONB,
    "files_fingerprint" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sandbox_repo_config_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sandbox_repo_config_requests_org_id_status_idx" ON "sandbox_repo_config_requests"("org_id", "status");
CREATE INDEX "sandbox_repo_config_requests_key_idx" ON "sandbox_repo_config_requests"("key");
CREATE INDEX "sandbox_repo_config_requests_requested_by_user_id_idx" ON "sandbox_repo_config_requests"("requested_by_user_id");

-- AddForeignKey
ALTER TABLE "sandbox_repo_config_requests" ADD CONSTRAINT "sandbox_repo_config_requests_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
