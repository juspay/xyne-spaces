import type { ModelRule } from "../models.js";

/** Admin, org, users, connections, tools, skills, subagents, apps, search evals. */
export const CATALOG_MODELS: Record<string, ModelRule> = {
  // An org's search-eval sheets and runs (acl/policies/search-eval.ts). The run worker acts as the
  // person who started the run.
  SearchEvalSheet: { org: "orgId" },
  SearchEvalRun: { org: "orgId" },
  // An org's design systems and the per-conversation pins to them (acl/policies/design-system.ts).
  DesignSystem: { org: "orgId" },
  ChatConversationDesignSystem: { org: "orgId" },
  // A person's public design links. The public viewer opens the one share its bearer token hashes
  // to (a grant, routes/design-shares.ts).
  DesignArtifactShare: { owner: "ownerUserId", org: "orgId" },
  // A person's runs of an artifact app's agent. An agent admin's analytics view opens the org's.
  ArtifactAppAgentRun: { owner: "userId", org: "orgId" },
  // Fast-subagent drift alerts of an org. The drift sweeper (queue/fast-drift-sweeper.ts) checks
  // every org's subagents on a timer and writes each org's alerts: it holds the scheduler.
  FastSubagentAlert: { org: "orgId", services: { scheduler: "write" } },
};
