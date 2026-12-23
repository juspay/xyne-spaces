-- The failure curator is removed: its suggestions and per-agent scan state go with it.
DROP TABLE IF EXISTS "agent_improvement_candidates";
DROP TABLE IF EXISTS "agent_curator_state";
