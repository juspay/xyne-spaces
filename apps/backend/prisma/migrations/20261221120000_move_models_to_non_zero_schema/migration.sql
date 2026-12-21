-- models.credentials holds LLM provider API keys; keep the table out of the Zero sync graph.
ALTER TABLE "public"."models" SET SCHEMA "non_zero";
