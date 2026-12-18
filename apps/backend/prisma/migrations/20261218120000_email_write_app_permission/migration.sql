-- Registers the email:write app permission in every environment.
--
-- POST /api/apps/email/:conversationId/reply now requires email:write; before, any app could
-- send a reply as its bot, even one granted only email:read. Like
-- 20260903000000_workflows_app_permissions, the row must arrive as a migration because
-- scripts/seed-app-permissions.ts does not run on deploy. Keep the two in sync.
INSERT INTO "public"."available_app_permissions" ("id", "name", "type", "description", "createdAt")
SELECT
  'email-write-permission',
  'email',
  'WRITE',
  'Send email replies on desk conversations from apps',
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "public"."available_app_permissions"
  WHERE "name" = 'email' AND "type" = 'WRITE'
);
