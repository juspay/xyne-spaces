-- Review batches are one per (org, agent, day): two orgs with the same agent slug no longer collide.
DROP INDEX IF EXISTS "pending_batch_reviews_agentSlug_reviewDate_key";
CREATE UNIQUE INDEX "pending_batch_reviews_orgId_agentSlug_reviewDate_key" ON "pending_batch_reviews"("orgId", "agentSlug", "reviewDate");
