import { describe, expect, it, vi } from "vitest";

/**
 * Every table with a database rule (acl/models.ts), against the real backstop: A and B are in org 1,
 * C is in org 2. A's row is read and changed by A; by B only where the row is the org's; by C never.
 * The table below is written out by hand, so a loosened rule fails here.
 */
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { memoryDb } = await import("./memory-db.testkit.js");
const { MODEL_RULES } = await import("./models.js");
const { runAs } = await import("./principal.js");
type Principal = import("./principal.js").Principal;

type Delegate = Record<"findMany" | "updateMany" | "deleteMany" | "create", (args: object) => Promise<any>>;

/** The field naming the row's person, or null for a table the whole org shares; and whether rows name an org. */
const TABLES: Record<string, { owner: string | null; org: boolean }> = {
  ScheduledJob: { owner: "userId", org: true },
  DailyBriefActivity: { owner: "userId", org: true },
  AgentRun: { owner: "userId", org: true },
  SearchEvalSheet: { owner: null, org: true },
  SearchEvalRun: { owner: null, org: true },
  DesignSystem: { owner: null, org: true },
  ChatConversationDesignSystem: { owner: null, org: true },
  DesignArtifactShare: { owner: "ownerUserId", org: true },
  ArtifactAppAgentRun: { owner: "userId", org: true },
  FastSubagentAlert: { owner: null, org: true },
  Conversation: { owner: "ownerUserId", org: true },
  ChatMessage: { owner: "userId", org: true },
  ChatConversationMeta: { owner: "userId", org: true },
  ChatProject: { owner: "ownerUserId", org: true },
  ChatProjectItem: { owner: "userId", org: true },
  ChatAttachment: { owner: "uploaderUserId", org: true },
  ConversationArtifact: { owner: "createdByUserId", org: true },
  AgentMemoryFile: { owner: null, org: true },
  PendingMemoryReview: { owner: null, org: true },
  PendingBatchReview: { owner: null, org: true },
  MemoryRecallHit: { owner: "userId", org: true },
  UserMemoryCandidate: { owner: "userId", org: false },
  TwinBehaviorSignal: { owner: "userId", org: false },
  TwinResponseFeedback: { owner: "userId", org: false },
  DigitalTwinPipelineEvent: { owner: "userId", org: false },
  SurfaceCall: { owner: "userId", org: true },
  SandboxRepoConfig: { owner: null, org: true },
  AgentRequest: { owner: null, org: true },
  CustomConnector: { owner: null, org: true },
  LoopCommandVersion: { owner: null, org: true },
  ChatProjectKnowledge: { owner: null, org: true },
  ArtifactComment: { owner: null, org: true },
  UserAgentConfig: { owner: "userId", org: true },
  UserAgentInstruction: { owner: "userId", org: true },
  SurfaceAccessToken: { owner: "userId", org: true },
  AgentRunStats: { owner: null, org: true },
  AgentRunToolStats: { owner: null, org: true },
  FastSubagentCall: { owner: null, org: true },
  XorReviewSample: { owner: null, org: true },
  ActiveGoal: { owner: null, org: true },
  AgentWidgetBinding: { owner: null, org: true },
  EvalGeneration: { owner: null, org: true },
  ExperimentRun: { owner: null, org: true },
  GeneratedContent: { owner: "userId", org: true },
  GatewayServiceRequest: { owner: null, org: true },
  GlobalMcpCredentials: { owner: null, org: true },
  InboxSource: { owner: "userId", org: true },
  LlmCallUsage: { owner: null, org: true },
  LocalHarnessRun: { owner: "userId", org: true },
  LoopCommandDefinition: { owner: null, org: true },
  LoopSequenceRun: { owner: null, org: true },
  ProactivePrefs: { owner: "userId", org: true },
  SharedProviderCredential: { owner: null, org: true },
  Skill: { owner: null, org: true },
  SubagentDefinition: { owner: null, org: true },
  SandboxRepoConfigRequest: { owner: null, org: true },
};

const SERVICE_RIGHTS = [
  "AgentRun: run-lookup read",
  "AgentRun: scheduler read",
  "AgentRun: xyne-claw read",
  "AgentRun: xyne-spaces read",
  "AgentWidgetBinding: xyne-spaces write",
  "DigitalTwinPipelineEvent: scheduler write",
  "FastSubagentAlert: scheduler write",
  "FastSubagentCall: scheduler read",
  "GeneratedContent: scheduler read",
  "GlobalMcpCredentials: xyne-claw-data-plane write",
  "LlmCallUsage: xyne-claw write",
  "LocalHarnessRun: scheduler read",
  "MemoryRecallHit: scheduler read",
  "PendingBatchReview: scheduler write",
  "SandboxRepoConfig: xyne-spaces read",
  "ScheduledJob: scheduler read",
  "SharedProviderCredential: xyne-claw-data-plane write",
  "Skill: xyne-spaces write",
  "SubagentDefinition: xyne-claw-data-plane read",
  "XorReviewSample: scheduler read",
];

const user = (userId: string, orgId: string): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("a", "org-1");
const B = user("b", "org-1");
const C = user("c", "org-2");

it("covers every ruled table", () => {
  expect(Object.keys(MODEL_RULES).sort()).toEqual(Object.keys(TABLES).sort());
});

describe.each(Object.entries(TABLES))("%s", (model, { owner, org }) => {
  const row = () => ({ id: "row-a", agentSlug: "helper", ...(owner ? { [owner]: "a" } : {}), ...(org ? { orgId: "org-1" } : {}) });
  const open = () => {
    const db = memoryDb({ [model]: [row()] });
    return { db, table: (db.client as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]! };
  };
  const shared = owner === null;

  it("reads: its own person, the org for a shared table, never another org", async () => {
    const { table } = open();
    const seen = async (p: Principal) => (await runAs(p, () => table.findMany({}))).length;
    expect(await seen(A)).toBe(1);
    expect(await seen(B)).toBe(shared ? 1 : 0);
    expect(await seen(C)).toBe(0);
  });

  it("changes and deletes: another org's person reaches nothing, nor does a colleague on a person's row", async () => {
    const { db, table } = open();
    for (const p of shared ? [C] : [B, C]) {
      expect(await runAs(p, () => table.updateMany({ data: { note: "x" } }))).toEqual({ count: 0 });
      expect(await runAs(p, () => table.deleteMany({}))).toEqual({ count: 0 });
    }
    expect(db.tables[model]).toEqual([row()]);
  });

  it("creates: a row naming another person or org is refused, and so is a query with no principal", async () => {
    const { db, table } = open();
    await expect(runAs(C, () => table.create({ data: { ...row(), id: "row-x" } }))).rejects.toThrow(/^acl:/);
    if (!shared) await expect(runAs(B, () => table.create({ data: { ...row(), id: "row-x" } }))).rejects.toThrow(/^acl:/);
    await expect(table.findMany({})).rejects.toThrow(/no principal/);
    expect(db.tables[model]).toHaveLength(1);
  });
});

/** Every right a service has on a table; it reaches every org's rows, so a new one belongs here too. */
it("opens tables only to the services listed here", () => {
  const rights = Object.entries(MODEL_RULES).flatMap(([model, rule]) => Object.entries(rule.services ?? {}).map(([name, right]) => `${model}: ${name} ${right}`));
  expect(rights.sort()).toEqual(SERVICE_RIGHTS);
});
