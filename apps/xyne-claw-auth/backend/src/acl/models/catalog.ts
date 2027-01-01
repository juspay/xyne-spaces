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
  // Who in the org may open an app is acl/policies/artifact-app.ts's: its owner, or its workspace once published.
  ArtifactApp: { org: "orgId" },
  ArtifactAppVersion: { org: "app.orgId" },
  ArtifactAppRestore: { org: "app.orgId" },
  ArtifactAppRecord: { org: "orgId" },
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
  // An org's agents; the policies decide who in the org may see or change each (acl/policies/agent.ts).
  // Spaces names an agent by its app or slug before anyone in its org is known, and its sync gives a
  // new org the default agents. The runtime's route for card clicks finds the agent whose secret
  // signed the click, the data plane the org a connection is sealed under. The scheduler lists them.
  Agent: {
    org: "orgId",
    services: { "xyne-spaces": "write", "xyne-claw": "read", "xyne-claw-data-plane": "read", scheduler: "read", "run-lookup": "read" },
  },
  // An org's skills, subagents and commands. Spaces' sync gives a new org its default skills.
  Skill: { org: "orgId", services: { "xyne-spaces": "write" } },
  SubagentDefinition: { org: "orgId", services: { "xyne-claw-data-plane": "read" } },
  LoopCommandDefinition: { org: "orgId" },
  // Credentials an org shares. The data plane stores one it sealed again after a refresh
  // (routes/model-credentials-internal.ts, routes/mcp-credentials-internal.ts). The usage poller lists
  // every org's shared logins on a timer: it holds the scheduler.
  SharedProviderCredential: { org: "orgId", services: { "xyne-claw-data-plane": "write", scheduler: "read" } },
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
  // Rows of an agent: who it is shared with, its prompts, tools, skills, knowledge and apps. Spaces' sync
  // gives a new org's default agents their prompt version, skills and tools.
  AgentShare: { org: "agent.orgId" },
  AgentPromptVersion: { org: "agent.orgId", services: { "xyne-spaces": "write" } },
  // Spaces reads which collections an agent may search, for a workflow step's allowed-tools picker.
  AgentCollection: { org: "agent.orgId", services: { "xyne-spaces": "read" } },
  AgentSkill: { org: "agent.orgId", services: { "xyne-spaces": "write" } },
  AgentTool: { org: "agent.orgId", services: { "xyne-spaces": "write" } },
  // Where an agent is added. An event or card click checks it before its person is known; Spaces lists
  // a workspace's agents.
  AgentSpacesInstall: { org: "agent.orgId", services: { "run-lookup": "read", "xyne-spaces": "read" } },
  // An agent's Slack apps. Slack's events and commands find theirs before a person is known.
  SurfaceAgent: { org: "agent.orgId", services: { "slack-ingress": "read" } },
  SurfaceAgentInstall: { org: "surfaceAgent.agent.orgId", services: { "slack-ingress": "read" } },
  // The login state of an org's messaging account.
  ChannelAuthState: { org: "connectedSurface.orgId" },
  // Which agents may call which; both are in one org.
  AgentDelegationGrant: { org: "orgId" },
  // The scheduler records the changes its timers make to an org's shared logins.
  AgentAuditLog: { org: "orgId", services: { scheduler: "write" } },
  // Keys and connections of an agent or a subagent. The data plane stores one it sealed again after a
  // refresh, as it does the shared ones above.
  AgentProviderCredentials: { org: "agent.orgId", services: { "xyne-claw-data-plane": "write" } },
  AgentMcpConnection: { org: "agent.orgId", services: { "xyne-claw-data-plane": "write" } },
  SubagentMcpConnection: { org: "subagent.orgId", services: { "xyne-claw-data-plane": "write" } },
  // A person's own keys and connections. An org admin's page opens the org's (routes/admin.ts).
  UserProviderCredentials: { owner: "userId", org: "user.orgId", services: { "xyne-claw-data-plane": "write" } },
  UserMcpConnection: { owner: "userId", org: "user.orgId", services: { "xyne-claw-data-plane": "write" } },
  UserSubagentConfig: { owner: "userId", org: "user.orgId" },
  // Rows of a subagent, a skill, a search eval, a scheduled job, an experiment.
  SubagentShare: { org: "subagentDefinition.orgId" },
  SubagentSkill: { org: "subagentDefinition.orgId" },
  SkillFile: { org: "skill.orgId" },
  SearchEvalQuery: { org: "sheet.orgId" },
  SearchEvalResult: { org: "run.orgId" },
  ScheduledJobRun: { org: "scheduledJob.orgId" },
  ExperimentFinding: { org: "experiment.orgId" },
  ExperimentReview: { org: "experiment.orgId" },
  // Evals: an org's folders of conversations, its judges, and what a run generated and scored.
  EvalFolder: { org: "orgId" },
  EvalConversation: { org: "folder.orgId" },
  EvalJudge: { org: "orgId" },
  EvalGeneratedTurn: { org: "generation.orgId" },
  EvalVerdict: { org: "turnResult.generation.orgId" },
  // Agent chains: an org's workflows, the channels they run in, and requests to open one to everybody.
  AgentChainWorkflow: { org: "orgId" },
  ChannelAgentChainBinding: { org: "orgId" },
  WorkflowGlobalRequest: { org: "workflow.orgId" },
  // A person's inbox: threads, what is open in them, whom they hear from, and nudges.
  TrackedThread: { owner: "userId", org: "user.orgId" },
  OpenLoop: { owner: "userId", org: "user.orgId" },
  InboxContact: { owner: "userId", org: "user.orgId" },
  NudgeLog: { owner: "userId", org: "user.orgId" },
} satisfies ModelRules;
