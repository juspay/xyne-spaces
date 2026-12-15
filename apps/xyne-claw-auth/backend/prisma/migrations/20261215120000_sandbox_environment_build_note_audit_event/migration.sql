-- Audit event for a renewed build note: an admin signed a new note for an approved
-- environment's builder Job (which repositories the git gateway lets it fetch, and
-- until when). A signature that lets a builder fetch code needs a durable trace.
--
-- Same pattern as 20261214120000_sandbox_environment_audit_events: one
-- ALTER TYPE ... ADD VALUE statement, in its own migration file.
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_BUILD_NOTE_RENEWED';
