import type { ModelRule } from "../models.js";

/** Memory banks, reviews, batches, recall hits, digital twins. */
export const MEMORY_MODELS: Record<string, ModelRule> = {
  // A file with no userId is the agent's, shared in its org; per-user files are keyed on the user
  // by agentMemoryFiles, so the rule is the org. An agent-owned run (the usage-pattern worker runs
  // as one) has only its own agent's files. No service writes them.
  AgentMemoryFile: { org: "orgId", agent: "agentSlug" },
  // Org-wide review queues: agent admins and editors review them (acl/policies/memory-bank.ts).
  PendingMemoryReview: { org: "orgId" },
  // The nightly cron makes one batch per (org, agent) from the day's runs; no person owns it.
  PendingBatchReview: { org: "orgId", services: { scheduler: "write" } },
  // The nightly retention sweep scores a bank's facts by every user's recall hits.
  MemoryRecallHit: { owner: "userId", org: "orgId", agent: "agentSlug", services: { scheduler: "read" } },
  // Digital twin: per person, no org column.
  UserMemoryCandidate: { owner: "userId" },
  // The daily job prunes events older than 30 days across all users.
  DigitalTwinPipelineEvent: { owner: "userId", services: { scheduler: "write" } },
  TwinBehaviorSignal: { owner: "userId" },
  TwinResponseFeedback: { owner: "userId" },
};
