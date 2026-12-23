import type { ModelRules } from "../models.js";

/** Admin, org, users, connections, tools, skills, subagents, apps, search evals. */
export const CATALOG_MODELS = {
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
  // An org's requests to share or change agents and skills, connectors, command versions, and what its
  // people keep on projects and artifacts. The policies decide who in the org may see each.
  AgentRequest: { org: "orgId" },
  CustomConnector: { org: "orgId" },
  LoopCommandVersion: { org: "orgId" },
  ChatProjectKnowledge: { org: "orgId" },
  ArtifactComment: { org: "orgId" },
  // A person's own: their settings and instructions for an agent, their surface tokens, their inbox
  // sources and preferences, and their briefs (the daily brief gauges count every org's).
  UserAgentConfig: { owner: "userId", org: "orgId" },
  UserAgentInstruction: { owner: "userId", org: "orgId" },
  SurfaceAccessToken: { owner: "userId", org: "orgId" },
  InboxSource: { owner: "userId", org: "orgId" },
  ProactivePrefs: { owner: "userId", org: "orgId" },
  GeneratedContent: { owner: "userId", org: "orgId", services: { scheduler: "read" } },
  // What a run used, written as the run's person when it ends (lib/tool-stats.ts). The drift sweeper
  // reads every org's subagent calls and reviews.
  AgentRunStats: { org: "orgId" },
  AgentRunToolStats: { org: "orgId" },
  FastSubagentCall: { org: "orgId", services: { scheduler: "read" } },
  XorReviewSample: { org: "orgId", services: { scheduler: "read" } },
  // An org's skills, subagents and commands. Spaces' sync gives a new org its default skills.
  Skill: { org: "orgId", services: { "xyne-spaces": "write" } },
  SubagentDefinition: { org: "orgId", services: { "xyne-claw-data-plane": "read" } },
  LoopCommandDefinition: { org: "orgId" },
  // Credentials an org shares. The data plane stores one it sealed again after a refresh
  // (routes/model-credentials-internal.ts, routes/mcp-credentials-internal.ts).
  SharedProviderCredential: { org: "orgId", services: { "xyne-claw-data-plane": "write" } },
  GlobalMcpCredentials: { org: "orgId", services: { "xyne-claw-data-plane": "write" } },
  // What runs leave behind: goals, experiments, loop sequences, evals and LLM usage. The runtime
  // reports usage for many runs in one batch.
  ActiveGoal: { org: "orgId" },
  ExperimentRun: { org: "orgId" },
  LoopSequenceRun: { org: "orgId" },
  EvalGeneration: { org: "orgId" },
  LlmCallUsage: { org: "orgId", services: { "xyne-claw": "write" } },
  // Cards agents posted. Spaces reports a pull request's new status, which updates its card.
  AgentWidgetBinding: { org: "orgId", services: { "xyne-spaces": "write" } },
  GatewayServiceRequest: { org: "orgId" },
} satisfies ModelRules;
