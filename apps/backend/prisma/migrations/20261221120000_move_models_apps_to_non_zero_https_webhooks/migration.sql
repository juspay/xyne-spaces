-- Keep models, apps and installed_apps out of the Zero client sync, and make app webhooks https-only.
--
-- 1. Move the tables to non_zero. models.credentials holds LLM provider keys; apps and
--    installed_apps are now served over REST (installed_apps also carries the deprecated
--    per-install signingSecret).
ALTER TABLE "public"."models" SET SCHEMA "non_zero";
ALTER TABLE "public"."apps" SET SCHEMA "non_zero";
ALTER TABLE "public"."installed_apps" SET SCHEMA "non_zero";

-- 2. App webhooks must be https. NULL (no webhook) and '' (cleared) stay allowed.
--    Keep in step with isHttpsWebhookUrl in packages/shared/src/utils/webhookUrl.ts.
--
--    NOT VALID: the rule is enforced for every new or updated row, but rows already stored are not
--    scanned, so this migration cannot fail on legacy data. A row that still holds an http:// URL
--    fails the check only when it is next written, until it is fixed. Find them with
--      SELECT id, "webhookUrl" FROM non_zero.apps WHERE "webhookUrl" !~* '^https://' AND "webhookUrl" <> '';
--      SELECT id, "webhookUrl" FROM non_zero.installed_apps WHERE "webhookUrl" !~* '^https://' AND "webhookUrl" <> '';
--    and, once both return nothing, run ALTER TABLE ... VALIDATE CONSTRAINT <name>.
ALTER TABLE "non_zero"."apps"
  ADD CONSTRAINT "apps_webhookUrl_https_check"
  CHECK ("webhookUrl" IS NULL OR "webhookUrl" = '' OR "webhookUrl" ~* '^https://[^[:space:]]+$') NOT VALID;

ALTER TABLE "non_zero"."installed_apps"
  ADD CONSTRAINT "installed_apps_webhookUrl_https_check"
  CHECK ("webhookUrl" IS NULL OR "webhookUrl" = '' OR "webhookUrl" ~* '^https://[^[:space:]]+$') NOT VALID;
