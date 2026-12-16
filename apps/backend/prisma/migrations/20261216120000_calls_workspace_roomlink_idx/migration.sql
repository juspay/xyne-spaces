-- CreateIndex
-- "@xyne" answers in a Meet bot's chat look up the earlier meetings on the same Meet link
-- (findEarlierMeetBotCarriers: workspaceId + roomLink, newest startedAt first). Without this the
-- lookup walks the workspace's calls until it finds them. roomLink is a short URL (an invite or
-- meeting link), well under the index entry limit.
-- CONCURRENTLY: calls is written on every call start and end.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "calls_workspaceId_roomLink_startedAt_idx"
  ON "public"."calls" ("workspaceId", "roomLink", "startedAt" DESC);
