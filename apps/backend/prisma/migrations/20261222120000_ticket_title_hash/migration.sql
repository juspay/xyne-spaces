-- A ticket's title is sealed (UNREADABLE_PRISMA_COLUMNS: Ticket.title): the backend carries it as an
-- UnreadableString and cannot compare or filter on it. `titleHash` is its keyed hash (fact `subjectHash`:
-- the title without Re: / Fwd: prefixes, keyed textHash), set on every title write, so equal titles
-- find each other within a workspace without reading either. Null until set (new writes, or the
-- /admin/ticket-title-backfill run for existing tickets).
ALTER TABLE "public"."tickets" ADD COLUMN "titleHash" TEXT;

CREATE INDEX "tickets_workspaceId_titleHash_idx" ON "public"."tickets"("workspaceId", "titleHash");
