-- System scopes: held only by seeded system apps (apps.scope = 'SYSTEM'), never granted from the
-- dashboard (appPermissionRepository refuses any "system.*" scope, and the catalog endpoint hides
-- them). See apps/backend/src/database/acl/app-principal.ts.
--
-- system.call_thread:write: post and update its own messages in the call thread of the run's
-- subject call, and read that thread.
-- system.call_artifacts:write: create the subject call's canvases (PRD, detailed summary) and
-- grant their first access; read and update the subject call and read its participants.
-- system.meet_summary:write: post its own messages in the conversation a Google Meet result is
-- for (named by SAM's authenticated callback), and read it.
-- system.automation_run:write: run an automation's steps within its author's reach: every table
-- allows what the app's own rule allows or what the author's rule would.
--
-- The apps, their installs and installed_app_permissions rows are seeded separately.
INSERT INTO "public"."available_app_permissions" ("id", "name", "type", "description", "createdAt")
SELECT
  'system-call-thread-write-permission',
  'system.call_thread',
  'WRITE',
  'System apps only: post in the call thread of the call a run is about',
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "public"."available_app_permissions"
  WHERE "name" = 'system.call_thread' AND "type" = 'WRITE'
);

INSERT INTO "public"."available_app_permissions" ("id", "name", "type", "description", "createdAt")
SELECT
  'system-call-artifacts-write-permission',
  'system.call_artifacts',
  'WRITE',
  'System apps only: create the canvases of the call a run is about',
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "public"."available_app_permissions"
  WHERE "name" = 'system.call_artifacts' AND "type" = 'WRITE'
);

INSERT INTO "public"."available_app_permissions" ("id", "name", "type", "description", "createdAt")
SELECT
  'system-meet-summary-write-permission',
  'system.meet_summary',
  'WRITE',
  'System apps only: post a Google Meet result in the conversation it is for',
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "public"."available_app_permissions"
  WHERE "name" = 'system.meet_summary' AND "type" = 'WRITE'
);

INSERT INTO "public"."available_app_permissions" ("id", "name", "type", "description", "createdAt")
SELECT
  'system-automation-run-write-permission',
  'system.automation_run',
  'WRITE',
  'System apps only: run an automation''s steps within what its author can reach',
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "public"."available_app_permissions"
  WHERE "name" = 'system.automation_run' AND "type" = 'WRITE'
);
