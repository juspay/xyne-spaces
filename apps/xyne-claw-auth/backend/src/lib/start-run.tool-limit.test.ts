/** A run with a tool limit (xyne-claw-shared run-tool-limit.ts) is sent to claw with only what is both its agent's and the limit's. */
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  prepareDataPlaneRun: vi.fn(),
  mark: vi.fn(async () => {}),
  record: vi.fn(async () => true),
  callees: vi.fn(async (_p: unknown, _id: string, slugs: string[]) => slugs.map((slug) => ({ slug }))),
  profiles: vi.fn(async (): Promise<Array<{ profile: string }>> => []),
}));
vi.mock("./session-tokens.js", () => ({ mintSessionToken: () => "token" }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://auth.local", defaultAgentSlug: "assistant" } }));
vi.mock("../db.js", () => {
  const skill = (slug: string) => ({ skill: { slug, name: slug, description: "", content: `# ${slug}`, files: [] } });
  const agent = {
    id: "a1", slug: "helper", orgId: "org-1", enabled: true, systemPrompt: "hi", delegationTier: "standard",
    config: {
      memoryEnabled: true,
      tools: { subagents: ["spaces", "jira"], direct: ["spaces-create-ticket"], custom: ["web-search"], callableAgents: ["researcher", "writer"], openPalette: "all" },
    },
    skills: [skill("triage"), skill("internal-runbook")],
  };
  const user = { id: "u1", orgId: "org-1", name: "U", email: "u@example.com" };
  const table = (row: unknown) => ({ findUnique: async () => row, findFirst: async () => row, findMany: async () => [] });
  return { prisma: { user: table(user), agent: table(agent) } };
});
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../repositories/index.js", () => ({
  userAgentInstructionRepository: { getEnabledText: async () => null },
  agentRunRepository: { start: async () => ({}), failIfRunning: async () => 1 },
  chatMessageRepository: { create: vi.fn() },
}));
vi.mock("./users-jit.js", () => ({ resolveClawUserIdForSpacesIdentity: async (id: string) => id, resolveCanonicalUserIdOrSelf: async (id: string) => id, spacesUserIdForClawUser: async () => null }));
vi.mock("./project-context.js", () => ({ resolveProjectInstructions: async () => null }));
vi.mock("./sdlc-repository-context.js", () => ({ resolveSdlcHubContextForUser: async () => undefined, loadHubRunContext: vi.fn() }));
vi.mock("./session-context.js", () => ({ getSessionByConv: async () => null }));
vi.mock("./fast-mode.js", () => ({ resolveFastMode: async () => false }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: async () => null, getDmChannelForUserAndAgent: async () => null }));
vi.mock("./data-plane.js", async (original) => ({ ...(await original<typeof import("./data-plane.js")>()), orgSandboxProfiles: m.profiles, prepareDataPlaneRun: m.prepareDataPlaneRun, cancelDataPlaneRun: vi.fn() }));
vi.mock("./dispatch-run.js", () => ({ dispatchRun: vi.fn() }));
vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: async () => false }));
vi.mock("./subagent-resolver.js", () => ({ resolveCustomSubagentsForRun: async () => [] }));
vi.mock("./callable-agent-resolver.js", () => ({ resolveCallableAgentsForRun: m.callees, resolveOrchestratorCallableAgentsForRun: async () => [] }));
vi.mock("./run-tool-limit-note.js", () => ({ markRunToolLimit: m.mark, recordRunToolLimit: m.record }));

const { persistRunStart, prepareRun } = await import("./start-run.js");

type Prepared = { ok: boolean; status?: number; prepared: { forwardBody: Record<string, unknown> } };

beforeEach(() => {
  m.mark.mockReset().mockResolvedValue(undefined);
  m.record.mockReset().mockResolvedValue(true);
  m.prepareDataPlaneRun.mockResolvedValue({ runId: "run-1", task: { ref: "r_1", marker: `⟦ref:r_${"a".repeat(24)}⟧` }, taskMeta: {}, platformCredentialRef: "p", classifierCredentialRef: "c" });
});

const run = (agentConfig?: Record<string, unknown>) =>
  prepareRun({
    body: { userId: "u1", task: "hi", agentSlug: "helper", sessionId: "wf-run-1", conversationId: "chat-1", providerConfigs: {}, ...(agentConfig ? { agentConfig } : {}) },
    isInternalRun: true,
    wantsSse: false,
  } as never) as unknown as Promise<Prepared>;

const limit = { subagents: ["spaces"], direct: [], custom: ["web-search"], callableAgents: ["researcher"], skills: ["triage"], collections: [], allKnowledge: false };

it("sends only the tools, callees and skills on the limit, with no open palette and no memory", async () => {
  const started = await run({ runToolLimit: limit });
  expect(started.ok).toBe(true);
  const body = started.prepared.forwardBody;
  const config = body["agentConfig"] as Record<string, unknown>;
  expect(config["tools"]).toEqual({ subagents: ["spaces"], direct: [], custom: ["web-search"], callableAgents: ["researcher"] });
  expect(config["memoryEnabled"]).toBe(false);
  expect((body["skills"] as Array<{ slug: string }>).map((sk) => sk.slug)).toEqual(["triage"]);
  expect(m.callees).toHaveBeenLastCalledWith(expect.anything(), "a1", ["researcher"], "org-1", expect.anything());
  expect(m.mark).toHaveBeenCalledWith("wf-run-1", limit);
});

it("gives an empty limit nothing", async () => {
  const empty = { subagents: [], direct: [], custom: [], callableAgents: [], skills: [], collections: [], allKnowledge: false };
  const body = (await run({ runToolLimit: empty })).prepared.forwardBody;
  expect((body["agentConfig"] as Record<string, unknown>)["tools"]).toEqual({ subagents: [], direct: [], custom: [], callableAgents: [] });
  expect(body["skills"] ?? []).toEqual([]);
});

it("refuses the run when its limit cannot be noted for the MCP gate", async () => {
  m.mark.mockRejectedValueOnce(new Error("redis down"));
  expect(await run({ runToolLimit: limit })).toMatchObject({ ok: false, status: 503 });
});

it("keeps the limit on the run's row before it is dispatched, and does not run it with no row to keep it", async () => {
  const { prepared } = (await run({ runToolLimit: limit })) as never as { prepared: Parameters<typeof persistRunStart>[0] };
  expect(await persistRunStart(prepared)).toBe(true);
  expect(m.record).toHaveBeenCalledWith("wf-run-1", limit);
  m.record.mockResolvedValueOnce(false);
  expect(await persistRunStart(prepared)).toBe(false);
  m.record.mockRejectedValueOnce(new Error("db down"));
  expect(await persistRunStart(prepared)).toBe(false);
  // The row is kept also when its caller wrote it.
  m.record.mockClear();
  expect(await persistRunStart({ ...prepared, body: { ...prepared.body, __persistedByCaller: true } })).toBe(true);
  expect(m.record).toHaveBeenCalledWith("wf-run-1", limit);
});

it("changes nothing for a run with no limit", async () => {
  const unlimited = await run();
  expect(await persistRunStart((unlimited as never as { prepared: Parameters<typeof persistRunStart>[0] }).prepared)).toBe(true);
  expect(m.record).not.toHaveBeenCalled();
  const body = unlimited.prepared.forwardBody;
  expect(((body["agentConfig"] as Record<string, unknown>)["tools"] as Record<string, unknown>)["subagents"]).toEqual(["spaces", "jira"]);
  expect((body["skills"] as unknown[]).length).toBe(2);
  expect(m.mark).not.toHaveBeenCalled();
});
