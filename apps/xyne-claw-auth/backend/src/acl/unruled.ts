/**
 * Models acl/backstop.ts does not check, each with the reason. acl/models.ts requires every Prisma
 * model to have a rule or an entry here (not both), so a new model is a decision, not a default.
 *
 * NOT_YET is the open list: those models hold a person's or an org's rows, and today only the
 * route guards (acl/guard.ts, acl/policies) keep them apart. Move a model to a rule in acl/models/*
 * to take it off; the list may only shrink.
 */
import type { Prisma } from "@prisma/client";

const IDENTITY = "identity and membership: read to build the principal and check roles";
const CATALOG = "platform-wide catalog, the same for every org";
const WORKSPACE = "keyed by Spaces workspace, not org: not ruled yet";
const NOT_YET = "not ruled yet: only the route guards check access";
const via = (parent: string) => `no owner or org column of its own: reached through its ${parent}`;

export const UNRULED = {
  // Identity
  User: IDENTITY,
  Organization: IDENTITY,
  OrgMember: IDENTITY,
  UserRole: IDENTITY,
  UserSurfaceIdentity: IDENTITY,
  SurfaceAccessToken: IDENTITY,
  GatewayIdentity: IDENTITY,
  // Catalogs
  Surface: CATALOG,
  Tool: CATALOG,
  Gateway: CATALOG,
  McpServer: CATALOG,
  LlmModelPrice: CATALOG,
  // Workspace-keyed
  ArtifactAppRecord: WORKSPACE,
  EntityTypeDefinition: WORKSPACE,
  EntityExtractionRun: WORKSPACE,
  // Rows of a parent model
  ChannelAuthState: via("connected surface"),
  SurfaceAgent: via("agent"),
  SurfaceAgentInstall: via("surface agent"),
  WorkflowGlobalRequest: via("workflow"),
  AgentSpacesInstall: via("agent"),
  SkillFile: via("skill"),
  AgentSkill: via("agent"),
  AgentCollection: via("agent"),
  AgentTool: via("agent"),
  ScheduledJobRun: via("scheduled job"),
  SubagentSkill: via("subagent definition"),
  ExperimentFinding: via("experiment"),
  ExperimentReview: via("experiment"),
  EvalGeneratedTurn: via("eval run"),
  EvalVerdict: via("eval turn"),
  SearchEvalQuery: via("search eval sheet"),
  SearchEvalResult: via("search eval run"),
  // Open: a person's or an org's rows with no rule yet
  ActiveGoal: NOT_YET,
  Agent: NOT_YET,
  AgentAuditLog: NOT_YET,
  AgentAwakeningRun: NOT_YET,
  AgentAwakeningState: NOT_YET,
  AgentChainWorkflow: NOT_YET,
  AgentCuratorState: NOT_YET,
  AgentDelegationGrant: NOT_YET,
  AgentImprovementCandidate: NOT_YET,
  AgentMcpConnection: NOT_YET,
  AgentPromptVersion: NOT_YET,
  AgentProviderCredentials: NOT_YET,
  AgentRequest: NOT_YET,
  AgentRunStats: NOT_YET,
  AgentRunToolStats: NOT_YET,
  AgentShare: NOT_YET,
  AgentWidgetBinding: NOT_YET,
  ArtifactApp: NOT_YET,
  ArtifactAppRestore: NOT_YET,
  ArtifactAppVersion: NOT_YET,
  ArtifactComment: NOT_YET,
  ChannelAgentChainBinding: NOT_YET,
  ChatProjectKnowledge: NOT_YET,
  ConnectedSurface: NOT_YET,
  CustomConnector: NOT_YET,
  EvalConversation: NOT_YET,
  EvalFolder: NOT_YET,
  EvalGeneration: NOT_YET,
  EvalJudge: NOT_YET,
  ExperimentRun: NOT_YET,
  FastSubagentCall: NOT_YET,
  GatewayServiceRequest: NOT_YET,
  GeneratedContent: NOT_YET,
  GlobalMcpCredentials: NOT_YET,
  InboxContact: NOT_YET,
  InboxSource: NOT_YET,
  LlmCallUsage: NOT_YET,
  LocalHarnessDevice: NOT_YET,
  LocalHarnessRun: NOT_YET,
  LocalHarnessSession: NOT_YET,
  LoopCommandDefinition: NOT_YET,
  LoopCommandVersion: NOT_YET,
  LoopSequenceRun: NOT_YET,
  NudgeLog: NOT_YET,
  OpenLoop: NOT_YET,
  ProactivePrefs: NOT_YET,
  ServiceRegistry: NOT_YET,
  SharedProviderCredential: NOT_YET,
  Skill: NOT_YET,
  SubagentDefinition: NOT_YET,
  SubagentMcpConnection: NOT_YET,
  SubagentShare: NOT_YET,
  SurfaceTenantLink: NOT_YET,
  TrackedThread: NOT_YET,
  UserAgentConfig: NOT_YET,
  UserAgentInstruction: NOT_YET,
  UserMcpConnection: NOT_YET,
  UserProviderCredentials: NOT_YET,
  UserSubagentConfig: NOT_YET,
  XorReviewSample: NOT_YET,
  XyneColleagueConfig: NOT_YET,
} satisfies { [M in Prisma.ModelName]?: string };
