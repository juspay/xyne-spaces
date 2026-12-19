-- Audit events for sandbox environments: who asked for one and who approved or rejected it, who changed an
-- existing profile, and who replaced an org's git token or copied it for the git gateway. Never a token: the entry
-- names the org.
--
-- A new enum value can't be used in the transaction that adds it, so these are in a migration of their own
-- (same pattern as 20261120090000_llm_price_audit_events).
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_REQUESTED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_APPROVED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ENVIRONMENT_REJECTED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ORG_TOKEN_REPLACED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_ORG_TOKEN_COPIED';
ALTER TYPE "AgentAuditEvent" ADD VALUE IF NOT EXISTS 'SANDBOX_PROFILE_EDITED';
