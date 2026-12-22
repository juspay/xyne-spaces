import type { ModelRules } from "../models.js";

/** Agent pages, metrics, scheduled jobs, run views. */
export const AGENT_VIEW_MODELS = {
  // A job runs as its owner (acl/policies/scheduled-job.ts). The scheduler worker reads a due job
  // only to learn whose it is, then runs it as that person (queue/scheduled-jobs-worker.ts).
  // An agent-owned run's jobs are its own agent's (acl/models.ts `agent`).
  ScheduledJob: { owner: "userId", org: "orgId", agent: "agentSlug", services: { scheduler: "read" } },
  DailyBriefActivity: { owner: "userId", org: "orgId" },
  // A run is its person's (an agent-owned run's person is "agent", acl/identity.ts runPrincipal,
  // and it has only its own agent's runs: `agent`);
  // org and agent views open the org's runs per request (acl/policies/agent-run.ts). Sweeps that
  // read across people, as the scheduler: the nightly memory cron (each day's runs per agent), the
  // failure curator and the usage-pattern passes (an agent's runs in its org), and the automation
  // queue (whether a held slot's run has settled). Spaces reads one proactivity episode's drafts,
  // which are runs of several agents' bots (routes/agent-proactivity.ts). The runtime's LLM-call
  // telemetry batch names many runs; ingest reads each run's org, person and agent to attribute
  // its calls (lib/llm-usage.ts ingestLlmCalls).
  AgentRun: { owner: "userId", org: "orgId", agent: "agentSlug", services: { scheduler: "read", "xyne-spaces": "read", "xyne-claw": "read", "run-lookup": "read" } },
} satisfies ModelRules;
