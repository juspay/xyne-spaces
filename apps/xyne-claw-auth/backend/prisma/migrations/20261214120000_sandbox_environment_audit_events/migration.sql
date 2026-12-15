-- Audit events for sandbox environment requests: who asked for an environment,
-- who approved or rejected it. An approval writes the profile a run reads, so
-- each of the three needs a durable trace.
--
-- Postgres requires ALTER TYPE ... ADD VALUE to run outside a transaction that
-- also uses the value; Prisma runs each migration file in its own transaction,
-- so single statements are fine (same pattern as 20261120090000_llm_price_audit_events).
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_REQUESTED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_APPROVED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_REJECTED';
