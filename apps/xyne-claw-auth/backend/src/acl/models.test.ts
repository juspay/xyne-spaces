import { describe, expect, it, vi } from "vitest";

/**
 * Every table with a database rule (acl/models.ts), against the real backstop: A and B are in org 1,
 * C is in org 2. A's row is read and changed by A; by B only where the row is the org's; by C never.
 * The table below is written out by hand, so a loosened rule fails here.
 */
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { memoryDb } = await import("./memory-db.testkit.js");
const { MODEL_RULES } = await import("./models.js");
const { relationsOf } = await import("./backstop.js");
const { addGrant, runAs } = await import("./principal.js");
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
  ConversationKeyDeletion: { owner: "userId", org: true },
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
  Agent: { owner: null, org: true },
  Skill: { owner: null, org: true },
  SubagentDefinition: { owner: null, org: true },
  AgentDelegationGrant: { owner: null, org: true },
  AgentAuditLog: { owner: null, org: true },
  AgentChainWorkflow: { owner: null, org: true },
  ChannelAgentChainBinding: { owner: null, org: true },
  EvalFolder: { owner: null, org: true },
  EvalJudge: { owner: null, org: true },
  ArtifactApp: { owner: null, org: true },
  ArtifactAppRecord: { owner: null, org: true },
};

/** Tables whose org is their parent's: the field naming the row's person (or null), and the way to the org. */
const CHILD_TABLES: Record<string, { owner: string | null; via: string }> = {
  AgentShare: { owner: null, via: "agent" },
  AgentPromptVersion: { owner: null, via: "agent" },
  AgentCollection: { owner: null, via: "agent" },
  AgentSkill: { owner: null, via: "agent" },
  AgentTool: { owner: null, via: "agent" },
  AgentSpacesInstall: { owner: null, via: "agent" },
  AgentProviderCredentials: { owner: null, via: "agent" },
  AgentMcpConnection: { owner: null, via: "agent" },
  SurfaceAgent: { owner: null, via: "agent" },
  SurfaceAgentInstall: { owner: null, via: "surfaceAgent.agent" },
  ChannelAuthState: { owner: null, via: "connectedSurface" },
  ArtifactAppVersion: { owner: null, via: "app" },
  ArtifactAppRestore: { owner: null, via: "app" },
  SubagentShare: { owner: null, via: "subagentDefinition" },
  SubagentSkill: { owner: null, via: "subagentDefinition" },
  SubagentMcpConnection: { owner: null, via: "subagent" },
  SkillFile: { owner: null, via: "skill" },
  SearchEvalQuery: { owner: null, via: "sheet" },
  SearchEvalResult: { owner: null, via: "run" },
  ScheduledJobRun: { owner: null, via: "scheduledJob" },
  ExperimentFinding: { owner: null, via: "experiment" },
  ExperimentReview: { owner: null, via: "experiment" },
  EvalConversation: { owner: null, via: "folder" },
  EvalGeneratedTurn: { owner: null, via: "generation" },
  EvalVerdict: { owner: null, via: "turnResult.generation" },
  WorkflowGlobalRequest: { owner: null, via: "workflow" },
  UserProviderCredentials: { owner: "userId", via: "user" },
  UserMcpConnection: { owner: "userId", via: "user" },
  UserSubagentConfig: { owner: "userId", via: "user" },
  LocalHarnessSession: { owner: "userId", via: "user" },
  TrackedThread: { owner: "userId", via: "user" },
  OpenLoop: { owner: "userId", via: "user" },
  InboxContact: { owner: "userId", via: "user" },
  NudgeLog: { owner: "userId", via: "user" },
};

const SERVICE_RIGHTS = [
  "Agent: run-lookup read",
  "Agent: scheduler read",
  "Agent: xyne-claw read",
  "Agent: xyne-claw-data-plane read",
  "Agent: xyne-spaces write",
  "AgentAuditLog: scheduler write",
  "AgentCollection: xyne-spaces read",
  "AgentMcpConnection: xyne-claw-data-plane write",
  "AgentPromptVersion: xyne-spaces write",
  "AgentProviderCredentials: xyne-claw-data-plane write",
  "AgentRun: run-lookup read",
  "AgentRun: scheduler read",
  "AgentRun: xyne-claw read",
  "AgentRun: xyne-spaces read",
  "AgentSkill: xyne-spaces write",
  "AgentSpacesInstall: run-lookup read",
  "AgentSpacesInstall: xyne-spaces read",
  "AgentTool: xyne-spaces write",
  "AgentWidgetBinding: xyne-spaces write",
  "ConversationKeyDeletion: scheduler read",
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
  "SharedProviderCredential: scheduler read",
  "SharedProviderCredential: xyne-claw-data-plane write",
  "Skill: xyne-spaces write",
  "SubagentDefinition: xyne-claw-data-plane read",
  "SubagentMcpConnection: xyne-claw-data-plane write",
  "SurfaceAgent: slack-ingress read",
  "SurfaceAgentInstall: slack-ingress read",
  "UserMcpConnection: xyne-claw-data-plane write",
  "UserProviderCredentials: xyne-claw-data-plane write",
  "XorReviewSample: scheduler read",
];

const user = (userId: string, orgId: string): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("a", "org-1");
const B = user("b", "org-1");
const C = user("c", "org-2");

it("covers every ruled table", () => {
  expect(Object.keys(MODEL_RULES).sort()).toEqual([...Object.keys(TABLES), ...Object.keys(CHILD_TABLES)].sort());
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

/** Tables an agent's own run reaches by its agent too. Every such run has the same person ("agent"), so org and agent are what separate them. */
const BY_AGENT = ["AgentMemoryFile", "AgentRun", "ChatConversationMeta", "ChatMessage", "Conversation", "MemoryRecallHit", "ScheduledJob"];
const agentRun = (orgId: string, agentSlug: string): Principal => ({ kind: "run", userId: "agent", ids: ["agent"], orgId, sessionId: "s", agentSlug });

it("names the tables with an agent's rows", () => {
  expect(Object.entries(MODEL_RULES).filter(([, rule]) => "agent" in rule).map(([model]) => model).sort()).toEqual(BY_AGENT);
});

describe.each(Object.entries(TABLES).filter(([, { owner, org }]) => owner && org))("%s, the same person's id in another org", (model, { owner }) => {
  it("reaches nothing and creates nothing", async () => {
    const row = { id: "row-a", agentSlug: "helper", [owner!]: "a", orgId: "org-1" };
    const db = memoryDb({ [model]: [row] });
    const table = (db.client as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]!;
    const elsewhere = user("a", "org-2");
    expect(await runAs(elsewhere, () => table.findMany({}))).toEqual([]);
    expect(await runAs(elsewhere, () => table.deleteMany({}))).toEqual({ count: 0 });
    await expect(runAs(elsewhere, () => table.create({ data: { ...row, id: "row-x" } }))).rejects.toThrow(/^acl:/);
  });
});

describe.each(BY_AGENT)("%s, an agent's own run", (model) => {
  it("reaches only its agent's rows in its org", async () => {
    const owner = TABLES[model]!.owner;
    const row = { id: "row-a", agentSlug: "helper", orgId: "org-1", ...(owner ? { [owner]: "agent" } : {}) };
    const db = memoryDb({ [model]: [row] });
    const table = (db.client as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]!;
    const seen = async (p: Principal) => (await runAs(p, () => table.findMany({}))).length;
    expect(await seen(agentRun("org-1", "helper"))).toBe(1);
    expect(await seen(agentRun("org-1", "other"))).toBe(0);
    expect(await seen(agentRun("org-2", "helper"))).toBe(0);
  });
});

/** The parents from the row up, each with its foreign key on the row below. */
function parentsOf(model: string, via: string): Array<{ key: string; parent: string }> {
  let at = model;
  return via.split(".").map((name) => {
    const relation = relationsOf(at).find((r) => r.name === name);
    if (!relation) throw new Error(`${at} has no relation ${name}`);
    at = relation.parent;
    return { key: relation.key, parent: relation.parent };
  });
}

describe.each(Object.entries(CHILD_TABLES))("%s, by its parent's org", (model, { owner, via }) => {
  const chain = parentsOf(model, via);
  const shared = owner === null;
  /** Rows under a parent of each org; a person's own table hangs off the person ("a" in org 1, "c" in org 2). */
  const open = () => {
    const tables: Record<string, Record<string, unknown>[]> = {};
    const ids = { "org-1": shared ? "p1" : "a", "org-2": shared ? "p2" : "c" };
    for (const [org, id] of Object.entries(ids)) {
      chain.forEach(({ parent }, i) => {
        const above = chain[i + 1] ? { [chain[i + 1]!.key]: id } : { orgId: org };
        (tables[parent] ??= []).push({ id, ...above });
      });
    }
    if (!shared) tables["User"]!.push({ id: "b", orgId: "org-1" });
    tables[model] = [row("row-a", ids["org-1"])];
    const db = memoryDb(tables);
    return { db, table: (db.client as Record<string, Delegate>)[model[0]!.toLowerCase() + model.slice(1)]! };
  };
  const row = (id: string, parent: string) => ({ id, [chain[0]!.key]: parent });

  it("reads, changes and deletes only under a parent of its org (or its own person)", async () => {
    const { db, table } = open();
    const seen = async (p: Principal) => (await runAs(p, () => table.findMany({}))).length;
    expect(await seen(A)).toBe(1);
    expect(await seen(B)).toBe(shared ? 1 : 0);
    expect(await seen(C)).toBe(0);
    for (const p of shared ? [C] : [B, C]) {
      expect(await runAs(p, () => table.updateMany({ data: { note: "x" } }))).toEqual({ count: 0 });
      expect(await runAs(p, () => table.deleteMany({}))).toEqual({ count: 0 });
    }
    expect(db.tables[model]).toHaveLength(1);
    await expect(table.findMany({})).rejects.toThrow(/no principal/);
  });

  it("creates and moves a row only under such a parent", async () => {
    const { db, table } = open();
    const [mine, theirs] = shared ? ["p1", "p2"] : ["a", "c"];
    await runAs(A, () => table.create({ data: row("row-b", mine!) }));
    await expect(runAs(A, () => table.create({ data: row("row-x", theirs!) }))).rejects.toThrow(/^acl:/);
    await expect(runAs(C, () => table.create({ data: row("row-x", mine!) }))).rejects.toThrow(/^acl:/);
    await expect(runAs(A, () => table.create({ data: { id: "row-x" } }))).rejects.toThrow(/^acl:/);
    await expect(runAs(A, () => table.updateMany({ data: { [chain[0]!.key]: theirs } }))).rejects.toThrow(/^acl:/);
    expect(db.tables[model]!.map((r) => r["id"])).toEqual(["row-a", "row-b"]);
  });
});

describe("an org admin's page over the org's people", () => {
  it("reaches their connections once granted, never another org's, and only in that request", async () => {
    const db = memoryDb({
      User: [{ id: "a", orgId: "org-1" }, { id: "b", orgId: "org-1" }, { id: "c", orgId: "org-2" }],
      UserMcpConnection: ["a", "b", "c"].map((userId) => ({ id: `conn-${userId}`, userId })),
    });
    const table = (db.client as Record<string, Delegate>)["userMcpConnection"]!;
    await runAs(A, async () => {
      addGrant("UserMcpConnection", { user: { orgId: "org-1" } });
      expect(await table.findMany({})).toHaveLength(2);
      expect(await table.deleteMany({})).toEqual({ count: 2 });
    });
    expect(db.tables["UserMcpConnection"]!.map((r) => r["id"])).toEqual(["conn-c"]);
    expect(await runAs(A, () => table.findMany({}))).toEqual([]);
  });
});

/** Every right a service has on a table; it reaches every org's rows, so a new one belongs here too. */
it("opens tables only to the services listed here", () => {
  const rights = Object.entries(MODEL_RULES).flatMap(([model, rule]) => Object.entries(rule.services ?? {}).map(([name, right]) => `${model}: ${name} ${right}`));
  expect(rights.sort()).toEqual(SERVICE_RIGHTS);
});
