/** A run's token names the conversation its session is kept under: the session locks are checked against it. */
import { beforeEach, expect, it, vi } from "vitest";

const SIGNED = "stop here: the token is all this test is about";
const m = vi.hoisted(() => ({ mint: vi.fn(), prepareDataPlaneRun: vi.fn(), cancel: vi.fn(), dispatch: vi.fn(), profiles: vi.fn(async (): Promise<Array<{ profile: string }>> => []) }));
vi.mock("./session-tokens.js", () => ({ mintSessionToken: m.mint }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://auth.local", defaultAgentSlug: "assistant" } }));
vi.mock("../db.js", () => {
  const agent = { id: "a1", slug: "helper", orgId: "org-1", enabled: true, config: { sandboxRepo: "xyne-spaces", style: "short" }, systemPrompt: "hi", skills: [] };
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
vi.mock("./data-plane.js", async (original) => ({ ...(await original<typeof import("./data-plane.js")>()), orgSandboxProfiles: m.profiles, prepareDataPlaneRun: m.prepareDataPlaneRun, cancelDataPlaneRun: m.cancel }));
vi.mock("./dispatch-run.js", () => ({ dispatchRun: m.dispatch }));
vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: async () => false }));

const { prepareRun, startRun } = await import("./start-run.js");
const { forgetSandboxProfiles } = await import("./sandbox-repo-configs.js");

beforeEach(() => {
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

it("gives a plain signed turn's rows the data plane's marker before it runs, and keeps only that", async () => {
  m.mint.mockReset().mockReturnValue("token");
  const marker = `⟦ref:r_${"a".repeat(24)}⟧`;
  m.prepareDataPlaneRun.mockResolvedValue({ runId: "run-1", task: { ref: "r_1", marker }, taskMeta: { command: "/dashboard" }, platformCredentialRef: "p", classifierCredentialRef: "c" });
  const onTask = vi.fn(async (_marker: string, _command?: string) => {});
  const start = () => prepareRun({
    body: { userId: "u1", task: "hello", agentSlug: "helper", conversationId: "chat-1", providerConfigs: {} }, isInternalRun: true, wantsSse: false,
    browser: { deviceSignature: "dev_1.p.s", signed: { task: "hello" } }, makeTitle: true, onTask,
  } as never);
  const started = await start();
  expect(m.prepareDataPlaneRun.mock.lastCall![0]).toMatchObject({ signedTask: "hello", makeTitle: true });
  expect(onTask).toHaveBeenCalledWith(marker, "/dashboard");
  expect(started).toMatchObject({ ok: true, prepared: { task: marker, command: "/dashboard", forwardBody: { task: marker } } });

  onTask.mockRejectedValueOnce(new Error("no row"));
  expect(await start()).toMatchObject({ ok: false, status: 500 });
  expect(m.cancel).toHaveBeenCalledTimes(1);
});

it("takes whose message started the run from its caller, never from the request", async () => {
  m.mint.mockReset().mockReturnValue("token");
  m.prepareDataPlaneRun.mockResolvedValue({ runId: "run-1", task: { ref: "r_1", marker: `⟦ref:r_${"a".repeat(24)}⟧` }, taskMeta: {}, platformCredentialRef: "p", classifierCredentialRef: "c" });
  const starter = async (input: object) => {
    const started = await prepareRun({
      body: { userId: "u1", task: "hi", agentSlug: "helper", conversationId: "chat-1", providerConfigs: {}, eventType: "APP_MENTIONED", triggerSource: "chat", startedByPerson: true, metadata: { startedByPerson: true } },
      isInternalRun: true, wantsSse: false, ...input,
    } as never);
    return (started as unknown as { prepared: { startedByPerson: boolean } }).prepared.startedByPerson;
  };
  expect(await starter({})).toBe(false);
  expect(await starter({ startedByPerson: true })).toBe(true);
});

it("leaves out the agent's pinned sandbox profile when its org doesn't have it", async () => {
  m.mint.mockReset().mockReturnValue("token");
  m.prepareDataPlaneRun.mockResolvedValue({ runId: "run-1", task: { ref: "r_1", marker: `⟦ref:r_${"a".repeat(24)}⟧` }, taskMeta: {}, platformCredentialRef: "p", classifierCredentialRef: "c" });
  const pinned = async () => {
    const started = await prepareRun({ body: { userId: "u1", task: "hi", agentSlug: "helper", conversationId: "chat-1", providerConfigs: {} }, isInternalRun: true, wantsSse: false } as never);
    return (started as unknown as { prepared: { forwardBody: { agentConfig: Record<string, unknown> } } }).prepared.forwardBody.agentConfig;
  };
  forgetSandboxProfiles("org-1");
  m.profiles.mockResolvedValueOnce([]);
  expect(await pinned()).toEqual({ style: "short" });
  forgetSandboxProfiles("org-1");
  m.profiles.mockResolvedValueOnce([{ profile: "xyne-spaces" }]);
  expect(await pinned()).toEqual({ style: "short", sandboxRepo: "xyne-spaces" });
});

it("starts an agent's own run with Spaces' note, and says when that note is refused", async () => {
  m.mint.mockReset().mockReturnValue("token");
  const start = (note?: string) => prepareRun({
    body: { userId: "agent", task: "triage", agentSlug: "helper", orgId: "org-1", conversationId: "automation-1", providerConfigs: {} }, isInternalRun: true, wantsSse: false,
    ...(note ? { spacesAgent: note } : {}),
  } as never);
  m.prepareDataPlaneRun.mockRejectedValue(new Error("data plane /v1/runs/start 403: own-run-note-required"));
  const refused = { ok: false, status: 403, error: "Spaces' note for this agent run is missing or no longer valid" };
  expect(await start("spaces-note")).toEqual(refused);
  expect(m.prepareDataPlaneRun.mock.lastCall![0]).toMatchObject({ approval: { spacesAgent: "spaces-note" } });
  expect(await start()).toEqual(refused);
  expect(m.prepareDataPlaneRun.mock.lastCall![0]).not.toHaveProperty("approval");
  // The run before it is still working: a retry may start later.
  m.prepareDataPlaneRun.mockRejectedValue(new Error("data plane /v1/runs/start 403: own-run-busy"));
  expect(await start("spaces-note")).toMatchObject({ ok: false, status: 503 });
});

it("ends an agent's own run that couldn't be queued, so its retry can start", async () => {
  m.mint.mockReset().mockReturnValue("token");
  m.prepareDataPlaneRun.mockResolvedValue({ runId: "run-1", task: { ref: "r_1", marker: `⟦ref:r_${"a".repeat(24)}⟧` }, taskMeta: {}, platformCredentialRef: "p", classifierCredentialRef: "c" });
  m.dispatch.mockRejectedValue(new Error("redis down"));
  const start = (userId: string) => startRun({
    body: { sessionId: "sess-1", userId, task: "triage", agentSlug: "helper", orgId: "org-1", conversationId: "automation-1", providerConfigs: {} }, isInternalRun: true, wantsSse: false,
  } as never);
  m.cancel.mockClear();
  expect(await start("agent")).toMatchObject({ ok: false, status: 502 });
  expect(m.cancel).toHaveBeenCalledExactlyOnceWith("sess-1");
  await start("u1");
  expect(m.cancel).toHaveBeenCalledOnce();
});
