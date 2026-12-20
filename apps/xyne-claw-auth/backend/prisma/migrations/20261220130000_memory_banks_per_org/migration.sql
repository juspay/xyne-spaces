-- Agent memory banks are per org from now on (bankIdForAgentOrg). The old slug-only banks are
-- dropped, not copied: every agent starts empty. Rows that point at an old bank's memories or
-- sessions go with them. The digital twin keeps its one bank (per person by tag), so its recall
-- hits and its users' memory candidates stay.
DELETE FROM "pending_memory_reviews";
DELETE FROM "pending_batch_reviews";

-- isDigitalTwinAgent's rule (xyne-claw-shared memory/types.ts): the slug, sanitized, is "digital-twin".
DELETE FROM "memory_recall_hits"
WHERE btrim(regexp_replace(lower("agentSlug"), '[^a-z0-9]+', '-', 'g'), '-') <> 'digital-twin';
