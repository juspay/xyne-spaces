-- apps and installed_apps are served over REST, not synced to clients through Zero.
ALTER TABLE "public"."apps" SET SCHEMA "non_zero";
ALTER TABLE "public"."installed_apps" SET SCHEMA "non_zero";
