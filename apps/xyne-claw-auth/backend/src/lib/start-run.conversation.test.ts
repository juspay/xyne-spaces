/** A run's token names the conversation its session is kept under: the session locks are checked against it. */
import { beforeEach, expect, it, vi } from "vitest";

const SIGNED = "stop here: the token is all this test is about";
const m = vi.hoisted(() => ({ mint: vi.fn(), prepareDataPlaneRun: vi.fn(), agentConfig: {} as Record<string, unknown>, callees: [] as unknown[] }));
vi.mock("./session-tokens.js", () => ({ mintSessionToken: m.mint }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://auth.local", defaultAgentSlug: "assistant" } }));
vi.mock("../db.js", () => {
  const agent = { id: "a1", slug: "helper", orgId: "org-1", enabled: true, get config() { return m.agentConfig; }, systemPrompt: "hi", skills: [] };
  const user = { id: "u1", orgId: "org-1", name: "U", email: "u@example.com" };
  const table = (row: unknown) => ({ findUnique: async () => row, findFirst: async () => row, findMany: async () => [] });
  return { prisma: { user: table(user), agent: table(agent) } };
});
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../repositories/index.js", () => ({ userAgentInstructionRepository: { getEnabledText: async () => null } }));
vi.mock("./users-jit.js", () => ({ resolveClawUserIdForSpacesIdentity: async (id: string) => id, resolveCanonicalUserIdOrSelf: async (id: string) => id, spacesUserIdForClawUser: async () => null }));
vi.mock("./project-context.js", () => ({ resolveProjectInstructions: async () => null }));
vi.mock("./sdlc-repository-context.js", () => ({ resolveSdlcHubContextForUser: async () => undefined, loadHubRunContext: vi.fn() }));
vi.mock("./session-context.js", () => ({ getSessionByConv: async () => null }));
vi.mock("./fast-mode.js", () => ({ resolveFastMode: async () => false }));
vi.mock("./spaces-db.js", () => ({ getWorkspaceIdForUser: async () => null, getDmChannelForUserAndAgent: async () => null }));
vi.mock("./data-plane.js", async (original) => ({ ...(await original<typeof import("./data-plane.js")>()), prepareDataPlaneRun: m.prepareDataPlaneRun }));
vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: async () => false }));

vi.mock("./callable-agent-resolver.js", () => ({ resolveCallableAgentsForRun: async () => m.callees, resolveOrchestratorCallableAgentsForRun: async () => [] }));

const { prepareRun } = await import("./start-run.js");

beforeEach(() => {
  m.agentConfig = {};
  m.mint.mockReset().mockImplementation(() => { throw new Error(SIGNED); });
});

async function signedConversation(body: Record<string, unknown>): Promise<unknown> {
  const input = { body: { userId: "u1", task: "hi", agentSlug: "helper", ...body }, isInternalRun: true, wantsSse: false };
  await expect(prepareRun(input)).rejects.toThrow(SIGNED);
  return m.mint.mock.lastCall![0].sessionConversationId;
}

it("signs the run's conversation, or its branch's own session when it has one", async () => {
  expect(await signedConversation({ conversationId: "chat-1" })).toBe("chat-1");
  expect(await signedConversation({ conversationId: "chat-1", piSessionConversationId: "chat-1__branch__m1" })).toBe("chat-1__branch__m1");
  expect(await signedConversation({})).toBeUndefined();
});

it("signs the profile the run may push with, from the agent's settings and what the dispatch allows", async () => {
  const signedPush = async (body: Record<string, unknown>) => {
    await signedConversation({ conversationId: "chat-1", ...body });
    return m.mint.mock.lastCall![0].pushProfile;
  };
  expect(await signedPush({ agentConfig: { sandboxRepo: "alpha" } })).toBeUndefined();
  m.agentConfig = { sandboxRepo: "alpha" };
  expect(await signedPush({})).toBe("alpha");
  expect(await signedPush({ eventType: "automation" })).toBeUndefined();
  expect(await signedPush({ eventType: "automation", agentConfig: { allowWriteInReadOnlyJob: true } })).toBe("alpha");
  m.agentConfig = { sandboxRepo: "alpha", forceReadOnlySandbox: true };
  expect(await signedPush({})).toBeUndefined();
});

it("signs for each agent it may call the profile that agent's own settings let it push with", async () => {
  m.agentConfig = { sandboxRepo: "callers-own", tools: { callableAgents: ["writer", "reader"] } };
  m.callees = [
    { slug: "writer", agentConfig: { sandboxRepo: "alpha" } },
    { slug: "reader", agentConfig: { sandboxRepo: "alpha", forceReadOnlySandbox: true } },
  ];
  const signed = async (eventType?: string) => {
    m.mint.mockReset().mockReturnValue("token");
    m.prepareDataPlaneRun.mockRejectedValue(new Error("stop here"));
    await prepareRun({
      body: { userId: "u1", task: "hi", agentSlug: "helper", conversationId: "chat-1", providerConfigs: {}, ...(eventType ? { eventType } : {}) }, isInternalRun: true, wantsSse: false,
    } as never);
    return Object.fromEntries(m.mint.mock.calls.map(([a]) => [a.agentSlug, a.pushProfile]));
  };
  expect(await signed()).toEqual({ helper: "callers-own", writer: "alpha", reader: undefined });
  expect(await signed("automation")).toEqual({ helper: undefined, writer: undefined, reader: undefined });
});

it("starts a sealed turn at the data plane with its box, command and title request", async () => {
  m.mint.mockReset().mockReturnValue("token");
  m.prepareDataPlaneRun.mockRejectedValue(new Error("stop here"));
  const sealedTask = { keyId: "k1", epk: "e", sealed: "s" };
  const start = async (signed: Record<string, unknown>, makeTitle?: boolean) => {
    await prepareRun({
      body: { userId: "u1", task: "", agentSlug: "helper", conversationId: "chat-1", providerConfigs: {} }, isInternalRun: true, wantsSse: false,
      browser: { deviceSignature: "dev_1.p.s", signed: { sealedTask, ...signed } }, makeTitle,
    } as never);
    return m.prepareDataPlaneRun.mock.lastCall![0];
  };
  expect(await start({ command: "/goal" }, true)).toMatchObject({ sealedTask, command: "/goal", makeTitle: true });
  expect((await start({})).makeTitle).toBeUndefined();
});
