-- Custom LLM endpoints are approved at the data plane now (claw_data_plane.llm_endpoints, an org
-- admin's passkey); claw-auth keeps no approvals or requests of its own (lib/llm-endpoints.ts).
DROP TABLE IF EXISTS "llm_endpoints";
