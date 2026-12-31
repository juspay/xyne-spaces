import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /artifact-app-agents/runs against an in-memory prisma running the real ACL backstop and
 * the real conversation policy: an app's conversation is claimed for the person running the app
 * before the run starts, and a run never goes into one someone else owns.
 */

const TASK_MARKER = `⟦ref:r_${"a".repeat(24)}⟧`;
const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, dispatched: [] as unknown[][], answer: { ok: false, status: 503, error: "Could not start the run" } as Record<string, unknown>, intakeDown: false, onDispatch: undefined as undefined | ((body: Record<string, unknown>) => void) }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({ ...(await importOriginal<object>()), isAgentAdmin: vi.fn(async () => false) }));
// Agent visibility is the resolver's (its relation filters are beyond the testkit).
vi.mock("../lib/callable-agent-resolver.js", () => ({ visibleAgentWhereForRunningUser: () => ({ scope: "global" }) }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ incr: async () => 1, expire: async () => 1 }) } }));
// The run itself doesn't start here: the claim comes before it.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (...args: [unknown, { onTask?: (marker: string) => Promise<void> }]) => {
    state.dispatched.push(args);
    if (state.answer["ok"]) await args[1].onTask?.(TASK_MARKER);
    state.onDispatch?.(args[0] as Record<string, unknown>);
    return state.answer;
  }),
  cancelRun: vi.fn(),
}));
vi.mock("../lib/callback-binding.js", () => ({ bindRun: async () => undefined }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: async () => false }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined }) }));
vi.mock("../lib/users-jit.js", async (importOriginal) => ({ ...(await importOriginal<object>()), resolveCanonicalUserIdOrSelf: async (id: string) => `canonical-${id}` }));
vi.mock("../lib/data-plane.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data-plane.js")>();
  return {
    ...real,
    credentialIntakeKey: async () => {
      if (state.intakeDown) throw new real.DataPlaneError(503, "down");
      return { keyId: "k1", publicKey: "intake-public-key" };
    },
    // The answer is for the viewer's browser: a route that asks to open it fails the test.
    revealRefs: async () => { throw new Error("opened outside the browser"); },
  };
});
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { artifactAppAgentsRouter } = await import("./artifact-app-agents.js");

const A: Principal = { kind: "user", userId: "user-a", ids: ["user-a"], orgId: "org-1" };
/** The conversation id artifact-app-agents.ts gives (app, person, key). */
const appConversation = (userId: string, key = "default") => `app_app-1_${createHash("sha256").update(userId).digest("hex").slice(0, 12)}_${key}`;

const sealedTask = { keyId: "k1", epk: "ZXBr", sealed: "Ym94" };
/** What an approved browser sends beside the box: its transit key and the device's signature. */
const signedHeaders = { "x-claw-transit-key": `key1.${"A".repeat(87)}`, "x-claw-device-signature": "dev_1.p.s" };
const start = { body: { appId: "app-1", agentSlug: "helper", sealedTask } as Record<string, unknown>, headers: signedHeaders as Record<string, string> };

async function run(p: Principal, sent: Partial<typeof start> = {}): Promise<number> {
  return (await call(p, "POST", "/runs", { ...start, ...sent })).status;
}

async function call(p: Principal, method: string, url: string, { body = {}, headers = {}, query = {} }: { body?: Record<string, unknown>; headers?: Record<string, string>; query?: Record<string, string> } = {}): Promise<{ status: number; body: Record<string, any> }> {
  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let status = 200;
    const req = {
      method, url, originalUrl: url, path: url,
      headers: { ...headers, ...(p.kind === "service" ? {} : { "x-user-id": p.userId, "x-org-id": p.orgId }) },
      body, query,
    } as unknown as Request;
    const res = {
      headersSent: false,
      status(code: number) { status = code; return this; },
      setHeader() { return this; },
      json(body: Record<string, any>) { resolve({ status, body }); return this; },
    } as unknown as Response;
    (artifactAppAgentsRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err ? reject(err) : resolve({ status: 404, body: {} })));
  });
  return runAs(p, send);
}

const owners = () => (state.tables["Conversation"] ?? []).map((c) => `${String(c["id"])}:${String(c["ownerUserId"])}`).sort();

beforeEach(() => {
  state.dispatched = [];
  state.answer = { ok: false, status: 503, error: "Could not start the run" };
  state.intakeDown = false;
  state.onDispatch = undefined;
  state.tables = {
    ArtifactApp: [{ id: "app-1", ownerUserId: "user-a", workspaceId: "ws-1", orgId: "org-1", isArchived: false, visibility: "workspace", publishedVersionId: null }],
    ArtifactAppVersion: [],
    UserSurfaceIdentity: [{ id: "id-a", surfaceId: "spaces", surfaceUserId: "user-a", userId: "user-a", surfaceWorkspaceId: "ws-1", orgId: "org-1", status: "ACTIVE" }],
    Agent: [{ id: "ag-1", orgId: "org-1", slug: "helper", name: "Helper", description: "", color: "#000", enabled: true, scope: "global", config: {} }],
    ArtifactAppAgentRun: [],
    AgentRun: [],
    Conversation: [],
    ChatMessage: [],
  };
});

describe("POST /artifact-app-agents/runs", () => {
  it("claims the app's conversation for the person running it before the run starts", async () => {
    await run(A);
    expect(owners()).toEqual([`${appConversation("user-a")}:user-a`]);
    expect(state.tables["ArtifactAppAgentRun"]).toHaveLength(1);
  });

  it("refuses to run into an app conversation someone else owns, and starts nothing", async () => {
    state.tables["Conversation"]!.push({ id: appConversation("user-a"), ownerUserId: "user-b", orgId: "org-1", kind: "app" });
    expect(await run(A)).toBe(404);
    expect(state.tables["ArtifactAppAgentRun"]).toHaveLength(0);
    expect(state.dispatched).toHaveLength(0);
    expect(owners()).toEqual([`${appConversation("user-a")}:user-b`]);
  });

  it("passes the box, its command, the signature and the browser's key to the run, and rows get the marker", async () => {
    state.answer = { ok: true, status: 200, sessionId: "sess-1", task: TASK_MARKER };
    const sent = await call(A, "POST", "/runs", { ...start, body: { ...start.body, command: "/design" } });
    expect(sent).toMatchObject({ status: 202, body: { run: { agentSlug: "helper", conversationId: appConversation("user-a"), status: "running" } } });
    const [payload, options] = state.dispatched[0]! as [Record<string, unknown>, Record<string, unknown>];
    expect(payload).toMatchObject({ task: "", conversationId: appConversation("user-a"), agentSlug: "helper" });
    expect(options).toMatchObject({
      browser: { transitKey: { id: "key1", publicKey: "A".repeat(87) }, deviceSignature: "dev_1.p.s", signed: { sealedTask, command: "/design" } },
    });
    expect(state.tables["ArtifactAppAgentRun"]).toMatchObject([{ prompt: TASK_MARKER, status: "running" }]);
    expect(state.tables["ChatMessage"]!.find((m) => m["role"] === "user")).toMatchObject({ content: TASK_MARKER, status: "completed" });
  });

  it("takes no prompt as text, with or without a box, and starts nothing", async () => {
    for (const body of [{ appId: "app-1", prompt: "go" }, { ...start.body, prompt: "go" }, { ...start.body, prompt: "" }, { appId: "app-1" }]) {
      const res = await call(A, "POST", "/runs", { ...start, body });
      expect(res).toMatchObject({ status: 400, body: { error: expect.stringContaining("refresh-required") } });
    }
    expect(await run(A, { body: { ...start.body, sealedTask: { ...sealedTask, sealed: "x".repeat(40_000) } } })).toBe(400);
    expect(await run(A, { body: { ...start.body, command: "summarise my salary" } })).toBe(400);
    expect(state.dispatched).toHaveLength(0);
    expect(state.tables["ArtifactAppAgentRun"]).toHaveLength(0);
  });

  it("asks for the browser's approval when the signature or the transit key is missing", async () => {
    for (const missing of Object.keys(signedHeaders)) {
      const headers = Object.fromEntries(Object.entries(signedHeaders).filter(([k]) => k !== missing));
      expect(await call(A, "POST", "/runs", { ...start, headers })).toMatchObject({ status: 403, body: { error: "approval-required" } });
    }
    expect(state.dispatched).toHaveLength(0);
  });

  it("says when the run needs approval or the prompt must be sent again, and leaves no turn running", async () => {
    const answers: Array<[Record<string, unknown>, number, string]> = [
      [{ ok: false, status: 403, error: "approval-required" }, 403, "approval-required"],
      [{ ok: false, status: 409, error: "intake-key-changed" }, 409, "The encryption key changed"],
      [{ ok: false, status: 403, error: "task-seal-refused" }, 403, "could not be verified"],
      [{ ok: false, status: 503, error: "internal detail" }, 502, "Could not start the agent."],
    ];
    for (const [answer, status, text] of answers) {
      state.answer = answer;
      expect(await call(A, "POST", "/runs", start)).toMatchObject({ status, body: { error: expect.stringContaining(text) } });
    }
    expect(state.tables["ChatMessage"]!.filter((m) => m["status"] === "running")).toHaveLength(0);
    expect(state.tables["ArtifactAppAgentRun"]!.every((r) => r["status"] === "failed")).toBe(true);
  });

  it("writes the run's row before it is dispatched, and closes it when the run doesn't start", async () => {
    let atDispatch: unknown;
    state.answer = { ok: true, status: 200, sessionId: "sess-1", task: TASK_MARKER };
    state.onDispatch = (body) => { atDispatch = state.tables["AgentRun"]!.at(-1)?.["sessionId"] === body["sessionId"]; };
    expect(await run(A)).toBe(202);
    expect(atDispatch).toBe(true);
    expect(state.tables["AgentRun"]).toMatchObject([{ userId: "user-a", triggerSource: "app", task: TASK_MARKER, status: "running", workspaceId: "ws-1" }]);

    state.tables["ArtifactAppAgentRun"] = [];
    state.tables["AgentRun"] = [];
    state.onDispatch = () => { state.answer = { ok: false, status: 503, error: "no" }; };
    expect(await run(A)).toBe(502);
    expect(state.tables["AgentRun"]).toMatchObject([{ status: "failed" }]);
    expect(state.tables["ChatMessage"]!.at(-1)).toMatchObject({ role: "assistant", status: "failed" });
  });
});

describe("GET /artifact-app-agents/intake", () => {
  it("names the agent, the conversation the run will start in, and whose run the prompt is sealed for", async () => {
    const res = await call(A, "GET", "/intake", { query: { appId: "app-1", key: "triage" } });
    expect(res).toMatchObject({
      status: 200,
      body: { agentSlug: "helper", conversationId: appConversation("user-a", "triage"), intake: { keyId: "k1", publicKey: "intake-public-key", org: "org-1", user: "canonical-user-a", agent: "ag-1" } },
    });
    await run(A, { body: { ...start.body, key: "triage" } });
    expect(owners()).toEqual([`${res.body["conversationId"]}:user-a`]);
  });

  it("refuses an app the caller can't open and an agent they can't reach, and says when there is no key", async () => {
    const stranger: Principal = { kind: "user", userId: "user-c", ids: ["user-c"], orgId: "org-1" };
    expect((await call(stranger, "GET", "/intake", { query: { appId: "app-1" } })).status).toBeGreaterThanOrEqual(403);
    expect((await call(A, "GET", "/intake", { query: { appId: "app-1", agentSlug: "other" } })).status).toBe(403);
    state.intakeDown = true;
    expect((await call(A, "GET", "/intake", { query: { appId: "app-1" } })).status).toBe(503);
  });
});

describe("GET /artifact-app-agents/runs/:id", () => {
  it("answers with the markers as stored and the citation tokens, for the viewer's browser to open", async () => {
    state.tables["ArtifactAppAgentRun"]!.push({ id: "aar-1", userId: "user-a", orgId: "org-1", appId: "app-1", sessionId: "sess-1", conversationId: "c-1", agentSlug: "helper", runKey: "default", prompt: TASK_MARKER, status: "running", error: null, createdAt: new Date() });
    state.tables["AgentRun"]!.push({ id: "ar-1", sessionId: "sess-1", userId: "user-a", orgId: "org-1", agentSlug: "helper", conversationId: "c-1", status: "completed", result: "⟦ref:r_out⟧", metadata: { citationTokens: ["t1"] } });
    expect((await call(A, "GET", "/runs/aar-1")).body["run"]).toMatchObject({ prompt: "", output: "⟦ref:r_out⟧", status: "completed", citationTokens: ["t1"] });
  });
});
