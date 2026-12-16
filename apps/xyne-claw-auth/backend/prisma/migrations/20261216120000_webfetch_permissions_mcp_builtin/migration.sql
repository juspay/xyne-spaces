-- Webfetch moved from claw-auth (server type `claw-builtin`) into the MCP service (`mcp-builtin`), and
-- the runtime keys a tool's permission as `<serverType>__<tool>`: an agent's ask/deny for webfetch
-- keeps applying under its new key.
UPDATE "agents"
SET "config" = jsonb_set(
  "config"::jsonb,
  '{toolPermissions}',
  (
    SELECT jsonb_object_agg(
      CASE WHEN p.key IN ('claw-builtin__webfetch', 'claw-builtin__webfetch_high_limit')
        THEN 'mcp-builtin__' || substring(p.key FROM length('claw-builtin__') + 1)
        ELSE p.key END,
      p.value
    )
    FROM jsonb_each("config"::jsonb -> 'toolPermissions') AS p
  )
)
WHERE jsonb_typeof("config"::jsonb -> 'toolPermissions') = 'object'
  AND ("config"::jsonb -> 'toolPermissions') ?| ARRAY['claw-builtin__webfetch', 'claw-builtin__webfetch_high_limit'];
