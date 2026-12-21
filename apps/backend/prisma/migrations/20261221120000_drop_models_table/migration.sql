-- The models table held LLM provider settings (models.credentials) and a list of model names for
-- the Claw model picker. Nothing reads it any more, so the table is dropped.
-- IF EXISTS on both schemas: an earlier version of this PR moved the table to non_zero first.
-- agents."modelId" stays as a plain column (there is no foreign key: relationMode = "prisma").
DROP TABLE IF EXISTS "public"."models";
DROP TABLE IF EXISTS "non_zero"."models";
