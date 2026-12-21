-- Agent awakening is removed: its scheduler state and wake history go with it.
DROP TABLE IF EXISTS "agent_awakening_runs";
DROP TABLE IF EXISTS "agent_awakening_state";
