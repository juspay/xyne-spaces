-- The partial unique indexes of 20260711120000 and 20260916210000, for a database created from
-- prisma/baseline, which records those migrations without running them. A no-op where they exist.

-- Duplicate pending proposals first, as 20260711120000 does: keep the oldest, reject the rest.
WITH ranked AS (
  SELECT
    "id",
    row_number() OVER (PARTITION BY "skillId", "requesterId" ORDER BY "createdAt", "id") AS rn
  FROM "agent_requests"
  WHERE "requestType" = 'skill_update' AND "status" = 'pending'
)
UPDATE "agent_requests" a
SET "status" = 'rejected',
    "reviewNote" = 'Superseded: duplicate pending proposal collapsed by uniqueness migration'
FROM ranked r
WHERE a."id" = r."id"
  AND a."status" = 'pending'
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS "agent_requests_pending_skill_update_uniq"
  ON "agent_requests" ("skillId", "requesterId")
  WHERE "requestType" = 'skill_update' AND "status" = 'pending';

-- A messaging account's default agent is its newest binding (binding one replaces the last).
DELETE FROM "surface_agents" a
USING "surface_agents" newer
WHERE a."surfaceTenantId" LIKE 'acct\_%'
  AND newer."surfaceId" = a."surfaceId"
  AND newer."surfaceTenantId" = a."surfaceTenantId"
  AND (newer."createdAt", newer."id") > (a."createdAt", a."id");

CREATE UNIQUE INDEX IF NOT EXISTS "surface_agents_one_default_per_channel_account"
  ON "surface_agents" ("surfaceId", "surfaceTenantId")
  WHERE "surfaceTenantId" LIKE 'acct\_%';
