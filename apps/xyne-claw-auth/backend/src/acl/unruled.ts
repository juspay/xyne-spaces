/**
 * The tables the database rules don't check, each with the reason. Every table needs a rule in
 * acl/models/* or a line here, never both: acl/models.ts fails the type-check otherwise, so adding
 * a table means deciding who may read it.
 *
 * A line here protects nothing: it records why there is no rule. A new table that holds a person's
 * or an org's rows gets a rule in acl/models/*, not a line here. NOT_YET, WORKSPACE, NO_ORG,
 * CONNECTORS and `via` are the tables still to rule; to take one off, give it a rule.
 */
import type { Prisma } from "@prisma/client";

const IDENTITY = "identity and membership: read to build the principal and check roles";
const CATALOG = "platform-wide, the same for every org";
const CONNECTORS = "shared built-ins and each org's custom connectors: only lib/connector-visibility.ts keeps those apart; not ruled yet";
const WORKSPACE = "keyed by Spaces workspace, not org: not ruled yet";
const NO_ORG = "holds people's rows but has no org column: a rule needs one first; not ruled yet";
const NOT_YET = "not ruled yet: only the route guards and the queries' own filters check access";
const via = (parent: string) => `belongs to its ${parent}, which decides access: not checked here`;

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
  ArtifactAppRecord: "keyed by Spaces workspace and, for private rows, the viewer (owner): not ruled yet",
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
  // Open: a person's or an org's rows with no rule yet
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
  // Matched by agent slug alone, so across orgs (agentChainWorkflowRepository, /debug chain).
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
