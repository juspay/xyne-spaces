-- Dependencies apply going forward only. A sub-ticket link made before dependencies existed was
-- never a blocker, so it must not start holding its parent back now.
--
-- Marking every existing link as already satisfied is what keeps it out of the dependency graph:
-- it never gates a stage move and never shows as Blocked. Links created from here on start with
-- no satisfaction and gate normally. The epoch value is deliberate: it is older than any "recently
-- unblocked" window, so no existing parent flashes an Unblocked badge after deploy.
--
-- Data only, idempotent (re-running changes nothing), and it touches no row created afterwards
-- because those rows already have, or later get, their own satisfaction stamp.
UPDATE "public"."ticket_sub_ticket_mappings"
SET "satisfiedAt" = TIMESTAMP '1970-01-01 00:00:00'
WHERE "satisfiedAt" IS NULL;
