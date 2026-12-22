/**
 * The tables the database rules don't check, each with the reason. Every table needs a rule in
 * acl/models/* or a line here, never both: acl/models.ts fails the type-check otherwise, so adding
 * a table means deciding who may read it.
 *
 * A new table that holds a person's or an org's rows gets a rule in acl/models/*, not a line here.
 * To take a table off this list, give it a rule.
 */
import type { Prisma } from "@prisma/client";

const IDENTITY = "identity and membership: read to build the principal and check roles";
const CATALOG = "platform-wide, the same for every org";
const CONNECTORS = "shared built-ins and each org's custom connectors: scoped by lib/connector-visibility.ts";
const WORKSPACE = "keyed by Spaces workspace, not org";
const NO_ORG = "no org column: a rule needs one first";
const NOT_YET = "scoped by its route guards and queries; a rule comes later";
const via = (parent: string) => `belongs to its ${parent}, which decides access`;

export const UNRULED = {
  // Identity
  User: IDENTITY,
  Organization: IDENTITY,
  OrgMember: IDENTITY,
  UserRole: IDENTITY,
  UserSurfaceIdentity: IDENTITY,
  // A person's surface token hashes. No code reads it.
  SurfaceAccessToken: NOT_YET,
  GatewayIdentity: "links a gateway's external user to a person, read when a gateway run starts",
  // Catalogs
  Surface: CATALOG,
  Tool: CONNECTORS,
  Gateway: CATALOG,
  McpServer: CONNECTORS,
  LlmModelPrice: CATALOG,
  // Workspace-keyed
  ArtifactAppRecord: "keyed by Spaces workspace and, for private rows, the viewer (owner)",
  EntityTypeDefinition: WORKSPACE,
  EntityExtractionRun: WORKSPACE,
  // Rows of a parent model
  ChannelAuthState: via("connected surface"),
  SurfaceAgent: via("agent"),
  SurfaceAgentInstall: via("surface agent"),
  WorkflowGlobalRequest: NO_ORG,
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
  // Rules to come
  ActiveGoal: NOT_YET,
  Agent: NOT_YET,
  AgentAuditLog: NOT_YET,
  AgentChainWorkflow: NO_ORG,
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
  ArtifactApp: WORKSPACE,
  ArtifactAppRestore: WORKSPACE,
  ArtifactAppVersion: WORKSPACE,
  ArtifactComment: NOT_YET,
  ChannelAgentChainBinding: NO_ORG,
  ChatProjectKnowledge: NOT_YET,
  ConnectedSurface: NOT_YET,
  CustomConnector: NOT_YET,
  EvalConversation: NO_ORG,
  EvalFolder: NO_ORG,
  EvalGeneration: NOT_YET,
  EvalJudge: NO_ORG,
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
  ServiceRegistry: "keyed by gateway tenant, shared by every org",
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
  XyneColleagueConfig: CATALOG,
} satisfies { [M in Prisma.ModelName]?: string };
