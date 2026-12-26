import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /artifact-app-agents/runs against an in-memory prisma running the real ACL backstop and
 * the real conversation policy: an app's conversation is claimed for the person running the app
 * before the run starts, and a run never goes into one someone else owns.
 */

const TASK_MARKER = `⟦ref:r_${"a".repeat(24)}⟧`;
const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, dispatched: [] as unknown[][], answer: { ok: false, status: 503, error: "Could not start the run" } as Record<string, unknown>, intakeDown: false, starts: {} as Record<string, number>, bound: [] as string[], redis: new Map<string, string>(), live: [] as Array<Record<string, unknown>>, meanwhile: null as (() => void) | null, bindDown: false }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({ ...(await importOriginal<object>()), isAgentAdmin: vi.fn(async () => false) }));
vi.mock("../lib/spaces-db.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getWorkspaceIdForUser: async () => "ws-1" }));
// Agent visibility is the resolver's (its relation filters are beyond the testkit).
vi.mock("../lib/callable-agent-resolver.js", () => ({ visibleAgentWhereForRunningUser: () => ({ scope: "global" }) }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({
  incr: async (key: string) => (state.starts[key] = (state.starts[key] ?? 0) + 1),
  decr: async (key: string) => (state.starts[key] = (state.starts[key] ?? 0) - 1),
  expire: async () => 1,
  // Read while a list is settled, between its rows and what is written back.
  mget: async (...keys: string[]) => (state.meanwhile?.(), keys.map((k) => state.redis.get(k) ?? null)),
  set: async (key: string, value: string) => (state.redis.has(key) ? null : (state.redis.set(key, value), "OK")),
  eval: async (_script: string, _n: number, key: string, holder: string) => (state.redis.get(key) === holder && state.redis.delete(key) ? 1 : 0),
}) } }));
vi.mock("../lib/live-conversation-bus.js", async (importOriginal) => ({ ...(await importOriginal<object>()), publishLiveEvent: (_conv: string, e: Record<string, unknown>) => void state.live.push(e) }));
// The run itself doesn't start here: the claim comes before it.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (...args: [unknown, { onTask?: (marker: string) => Promise<void> }]) => {
    state.dispatched.push(args);
    if (state.answer["ok"]) await args[1].onTask?.(TASK_MARKER);
    return { sessionId: (args[0] as { sessionId: string }).sessionId, ...state.answer };
  }),
  cancelRun: vi.fn(),
}));
vi.mock("../lib/callback-binding.js", () => ({
  bindRun: async (id: string) => {
    if (state.bindDown) throw new Error("redis down");
    state.bound.push(id);
  },
  unbindRun: async (id: string) => void (state.bound = state.bound.filter((b) => b !== id)),
}));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: async () => false }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined }) }));
vi.mock("../lib/users-jit.js", async (importOriginal) => ({ ...(await importOriginal<object>()), resolveCanonicalUserIdOrSelf: async (id: string) => `canonical-${id}` }));
const revealRefs = vi.hoisted(() => vi.fn());
vi.mock("../lib/data-plane.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data-plane.js")>();
  return {
    ...real,
    credentialIntakeKey: async () => {
      if (state.intakeDown) throw new real.DataPlaneError(503, "down");
      return { keyId: "k1", publicKey: "intake-public-key" };
    },
    // The answer is for the viewer's browser: no route here asks to open it.
    revealRefs,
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
const { cancelRun, runFor } = await import("../lib/run-control.js");
const { artifactAppAgentsRouter } = await import("./artifact-app-agents.js");

const stranger: Principal = { kind: "user", userId: "user-c", ids: ["user-c"], orgId: "org-1" };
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

const slotsTaken = () => Object.values(state.starts).reduce((a, b) => a + b, 0);
const owners = () => (state.tables["Conversation"] ?? []).map((c) => `${String(c["id"])}:${String(c["ownerUserId"])}`).sort();

beforeEach(() => {
  state.dispatched = [];
  state.answer = { ok: false, status: 503, error: "Could not start the run" };
  state.intakeDown = false;
  state.starts = {};
  state.bound = [];
  state.redis.clear();
  state.live = [];
  state.meanwhile = null;
  state.bindDown = false;
  state.tables = {
    ArtifactApp: [{ id: "app-1", ownerUserId: "user-a", workspaceId: "ws-1", orgId: "org-1", isArchived: false, visibility: "workspace", publishedVersionId: null }],
    ArtifactAppVersion: [],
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
    // Refused before a run: nothing of it is left, and the hourly allowance isn't used.
    for (const [answer, status, text] of answers) {
      state.answer = answer;
      expect(state.tables["ArtifactAppAgentRun"]).toHaveLength(0);
      expect(state.tables["ChatMessage"]).toHaveLength(0);
      expect(state.tables["AgentRun"]).toHaveLength(0);
      expect(state.bound).toHaveLength(0);
      expect(slotsTaken()).toBe(0);
      expect(await call(A, "POST", "/runs", start)).toMatchObject({ status, body: { error: expect.stringContaining(text) } });
    }
    expect(state.tables["ChatMessage"]!.filter((m) => m["status"] === "running")).toHaveLength(0);
    expect(state.tables["ArtifactAppAgentRun"]).toMatchObject([{ status: "failed" }]);
    expect(state.tables["AgentRun"]).toMatchObject([{ status: "failed" }]);
    expect(slotsTaken()).toBe(1);
    // A tab that follows the start is told each time.
    expect(state.live).toHaveLength(answers.length);
    expect(state.live).toContainEqual(expect.objectContaining({ type: "done", conversationId: appConversation("user-a"), userId: "user-a" }));
  });

  it("gives a slot back to the hour it was taken from", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T10:59:59Z"), toFake: ["Date"] });
    try {
      state.answer = { ok: false, status: 403, error: "approval-required" };
      vi.mocked(runFor).mockImplementationOnce(async () => (vi.setSystemTime(new Date("2026-01-01T11:00:05Z")), state.answer as never));
      expect(await run(A)).toBe(403);
      state.answer = { ok: false, status: 503, error: "down" };
      await run(A);
      expect(Object.values(state.starts)).toEqual([0, 1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("frees a thread whose run was lost, also when its runs are only listed", async () => {
    const old = new Date(Date.now() - 48 * 3600_000);
    const row = { userId: "user-a", orgId: "org-1", appId: "app-1", conversationId: appConversation("user-a"), agentSlug: "helper", runKey: "default", prompt: "", error: null, createdAt: old };
    state.tables["ArtifactAppAgentRun"]!.push(
      { ...row, id: "never-sent", sessionId: null, status: "pending" },
      { ...row, id: "no-answer", sessionId: "s-lost", status: "running" },
      { ...row, id: "stopped", sessionId: "s-stopped", status: "cancelled" },
      { ...row, id: "just-sent", sessionId: null, status: "pending", runKey: "new", createdAt: new Date() },
    );
    const agentRun = { userId: "user-a", orgId: "org-1", agentSlug: "helper", status: "running", result: null, metadata: null, startedAt: old };
    state.tables["AgentRun"]!.push({ ...agentRun, id: "r1", sessionId: "s-lost" }, { ...agentRun, id: "r2", sessionId: "s-stopped" });
    const listed = (await call(A, "GET", "/runs", { query: { appId: "app-1" } })).body["runs"] as Array<{ id: string; status: string; error: string | null }>;
    expect(Object.fromEntries(listed.map((r) => [r.id, [r.status, r.error]]))).toEqual({
      "never-sent": ["failed", "not-started"],
      "no-answer": ["failed", "lost"],
      stopped: ["cancelled", null],
      "just-sent": ["pending", null],
    });
    expect(state.tables["ArtifactAppAgentRun"]!.map((r) => r["status"])).toEqual(["failed", "failed", "cancelled", "pending"]);
  });
});

describe("settling an app's run", () => {
  const HOUR = 3600_000;
  const row = (id: string, ageMs: number, more: Record<string, unknown> = {}) => ({ id, userId: "user-a", orgId: "org-1", appId: "app-1", sessionId: `s-${id}`, conversationId: appConversation("user-a", id), agentSlug: "helper", runKey: id, prompt: "", status: "running", error: null, createdAt: new Date(Date.now() - ageMs), ...more });
  const record = (id: string, ageMs: number, more: Record<string, unknown> = {}) => ({ id: `r-${id}`, sessionId: `s-${id}`, userId: "user-a", orgId: "org-1", agentSlug: "helper", status: "running", result: null, error: null, metadata: null, startedAt: new Date(Date.now() - ageMs), ...more });
  const listed = async () => Object.fromEntries(((await call(A, "GET", "/runs", { query: { appId: "app-1" } })).body["runs"] as Array<Record<string, unknown>>).map((r) => [r["id"], [r["status"], r["error"], r["output"]]]));

  it("goes by whether the run is alive, not by its age", async () => {
    state.tables["ArtifactAppAgentRun"]!.push(row("held", 2.5 * HOUR), row("queued", 0.5 * HOUR), row("lost", 2 * HOUR), row("unrecorded", 0.5 * HOUR), row("late", 3 * HOUR, { status: "failed", error: "lost" }));
    state.tables["AgentRun"]!.push(record("held", 2.5 * HOUR), record("queued", 0.5 * HOUR), record("lost", 2 * HOUR), record("late", 3 * HOUR, { status: "completed", result: TASK_MARKER }));
    state.redis.set("claw:run-owner:s-held", "pod-1:x");
    expect(await listed()).toEqual({
      held: ["running", null, null],
      queued: ["running", null, null],
      lost: ["failed", "lost", null],
      unrecorded: ["failed", "lost", null],
      late: ["completed", null, TASK_MARKER],
    });
    expect((await call(A, "POST", "/runs", { ...start, body: { ...start.body, key: "held" } })).status).toBe(409);
  });

  it("gives the result that came while it was settling, and leaves a row written meanwhile", async () => {
    state.tables["ArtifactAppAgentRun"]!.push(row("answered", 2 * HOUR), row("sent", HOUR, { sessionId: null, status: "pending" }));
    state.tables["AgentRun"]!.push(record("answered", 2 * HOUR), record("sent", 0));
    state.meanwhile = () => {
      const write = (table: string, id: string, data: Record<string, unknown>) => (state.tables[table] = state.tables[table]!.map((r) => (r["id"] === id ? { ...r, ...data } : r)));
      write("AgentRun", "r-answered", { status: "completed", result: TASK_MARKER });
      write("ArtifactAppAgentRun", "sent", { sessionId: "s-sent", status: "running" });
    };
    expect(await listed()).toEqual({ answered: ["completed", null, TASK_MARKER], sent: ["running", null, null] });
    expect(state.tables["ArtifactAppAgentRun"]![1]).toMatchObject({ status: "running", error: null });
  });

  it("keeps a run cancelled when a second cancel is refused", async () => {
    state.tables["ArtifactAppAgentRun"]!.push(row("c", 1000));
    state.tables["AgentRun"]!.push(record("c", 1000));
    let refuse: (r: never) => void = () => undefined;
    vi.mocked(cancelRun).mockReturnValueOnce(new Promise((resolve) => (refuse = resolve))).mockResolvedValueOnce({ status: 200, body: {} });
    const second = call(A, "POST", "/runs/c/cancel");
    await vi.waitFor(() => expect(cancelRun).toHaveBeenCalled());
    // What the first call read stays as it was then.
    state.tables["ArtifactAppAgentRun"] = state.tables["ArtifactAppAgentRun"]!.map((r) => ({ ...r }));
    expect((await call(A, "POST", "/runs/c/cancel")).status).toBe(200);
    refuse({ status: 404, body: {} } as never);
    expect((await second).status).toBe(502);
    expect(state.tables["ArtifactAppAgentRun"]).toMatchObject([{ status: "cancelled" }]);
  });
});

describe("starting an app's run", () => {
  it("takes no slot for a start over the limit", async () => {
    state.answer = { ok: false, status: 403, error: "approval-required" };
    const hour = Math.floor(Date.now() / 3600_000);
    const keys = [hour, hour + 1].map((h) => `artifact-app-agents:rate:user-a:${h}`);
    for (const k of keys) state.starts[k] = 30;
    expect(await run(A)).toBe(429);
    expect(keys.map((k) => state.starts[k])).toEqual([30, 30]);
  });

  it("starts one of two at the same moment, and the other finds its row", async () => {
    let accept: (r: never) => void = () => undefined;
    vi.mocked(runFor).mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
    const both = [run(A), run(A)];
    expect(await Promise.race(both)).toBe(409);
    expect(state.tables["ArtifactAppAgentRun"]).toHaveLength(1);
    accept({ ok: true, sessionId: "sess-1", task: TASK_MARKER } as never);
    expect((await Promise.all(both)).sort()).toEqual([202, 409]);
  });

  it("says busy, and starts nothing, when another start holds the thread all the while", async () => {
    state.redis.set(`artifact-app-agents:starting:${appConversation("user-a")}`, "another");
    vi.useFakeTimers();
    try {
      const sent = call(A, "POST", "/runs", start);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await sent).toMatchObject({ status: 409, body: { code: "run_in_progress" } });
    } finally {
      vi.useRealTimers();
    }
    expect(state.dispatched).toHaveLength(0);
    expect(slotsTaken()).toBe(0);
  });

  it("closes the turn and says so when the run can't be bound", async () => {
    state.bindDown = true;
    expect(await run(A)).toBe(502);
    expect(state.dispatched).toHaveLength(0);
    expect(state.tables["ChatMessage"]!.filter((m) => m["status"] === "running")).toHaveLength(0);
    expect(state.tables["ArtifactAppAgentRun"]).toMatchObject([{ status: "failed" }]);
    expect(state.live).toMatchObject([{ type: "done" }]);
  });

  it("names the run on its row before it starts, and keeps a started run whose row can't be written after", async () => {
    vi.mocked(runFor).mockImplementationOnce((async (payload: { sessionId: string }) => {
      const row = state.tables["ArtifactAppAgentRun"]![0]!;
      expect(row).toMatchObject({ sessionId: payload.sessionId, status: "pending" });
      // Not stopped before claw has it.
      expect((await call(A, "POST", `/runs/${String(row["id"])}/cancel`)).status).toBe(409);
      Object.defineProperty(row, "status", { get: () => "pending", set: () => { throw new Error("db down"); }, enumerable: true });
      return { ok: true, sessionId: payload.sessionId, task: TASK_MARKER };
    }) as never);
    expect(await run(A)).toBe(202);
    expect((await call(A, "GET", "/runs", { query: { appId: "app-1" } })).body["runs"]).toMatchObject([{ status: "pending" }]);
    expect(state.live).toEqual([]);
  });

  it("frees a thread whose dispatch died, but not one a pod runs", async () => {
    for (const id of ["died", "held"]) {
      const at = new Date(Date.now() - 5 * 60_000);
      state.tables["ArtifactAppAgentRun"]!.push({ id, userId: "user-a", orgId: "org-1", appId: "app-1", sessionId: `s-${id}`, conversationId: appConversation("user-a", id), agentSlug: "helper", runKey: id, prompt: "", status: "pending", error: null, createdAt: at });
      state.tables["AgentRun"]!.push({ id: `r-${id}`, sessionId: `s-${id}`, userId: "user-a", orgId: "org-1", agentSlug: "helper", status: "running", result: null, error: null, metadata: null, startedAt: at });
    }
    state.redis.set("claw:run-owner:s-held", "pod-1:x");
    const listed = (await call(A, "GET", "/runs", { query: { appId: "app-1" } })).body["runs"] as Array<Record<string, unknown>>;
    expect(Object.fromEntries(listed.map((r) => [r["id"], [r["status"], r["error"]]]))).toEqual({ died: ["failed", "not-started"], held: ["pending", null] });
  });

  it("has the run's record before the run starts, so an early result is kept", async () => {
    vi.mocked(runFor).mockImplementationOnce((async (payload: { sessionId: string }) => {
      const record = state.tables["AgentRun"]!.find((r) => r["sessionId"] === payload.sessionId)!;
      Object.assign(record, { status: "completed", result: TASK_MARKER });
      return { ok: true, sessionId: payload.sessionId, task: TASK_MARKER };
    }) as never);
    expect(await run(A)).toBe(202);
    expect((await call(A, "GET", "/runs", { query: { appId: "app-1" } })).body["runs"]).toMatchObject([{ status: "completed", output: TASK_MARKER }]);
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
    expect((await call(stranger, "GET", "/intake", { query: { appId: "app-1" } })).status).toBe(403);
    expect(await run(stranger)).toBe(403);
    expect((await call(A, "GET", "/intake", { query: { appId: "app-1", agentSlug: "other" } })).status).toBe(403);
    expect(await run(A, { body: { ...start.body, agentSlug: "other" } })).toBe(403);
    expect(state.dispatched).toHaveLength(0);
    state.intakeDown = true;
    expect((await call(A, "GET", "/intake", { query: { appId: "app-1" } })).status).toBe(503);
  });
});

describe("GET /artifact-app-agents/runs", () => {
  const ANSWER_MARKER = `⟦ref:r_${"b".repeat(24)}⟧`;
  beforeEach(() => {
    state.tables["ArtifactAppAgentRun"]!.push({ id: "aar-1", userId: "user-a", orgId: "org-1", appId: "app-1", sessionId: "sess-1", conversationId: appConversation("user-a"), agentSlug: "helper", runKey: "default", prompt: TASK_MARKER, status: "running", error: null, createdAt: new Date() });
    state.tables["AgentRun"]!.push({ id: "ar-1", sessionId: "sess-1", userId: "user-a", orgId: "org-1", agentSlug: "helper", conversationId: appConversation("user-a"), status: "completed", result: ANSWER_MARKER, metadata: { citationTokens: ["t1"] } });
  });

  it("answers with the markers as stored and the citation tokens, for the viewer's browser to open", async () => {
    const run = { prompt: "", output: ANSWER_MARKER, status: "completed", citationTokens: ["t1"] };
    expect((await call(A, "GET", "/runs/aar-1")).body["run"]).toMatchObject(run);
    expect((await call(A, "GET", "/runs", { query: { appId: "app-1" } })).body["runs"]).toMatchObject([run]);
    expect(revealRefs).not.toHaveBeenCalled();
  });

  it("gives each viewer of a published app their own runs only", async () => {
    Object.assign(state.tables["ArtifactApp"]![0]!, { visibility: "WORKSPACE" });
    state.answer = { ok: true, status: 200, task: TASK_MARKER };
    const B: Principal = { kind: "user", userId: "user-b", ids: ["user-b"], orgId: "org-1" };
    expect(await run(B)).toBe(202);
    const answer = `⟦ref:r_${"c".repeat(24)}⟧`;
    Object.assign(state.tables["AgentRun"]!.find((r) => r["userId"] === "user-b")!, { status: "completed", result: answer });
    const mine = state.tables["ArtifactAppAgentRun"]!.find((r) => r["userId"] === "user-b")!["id"] as string;

    for (const [viewer, own, other, output] of [[A, "aar-1", mine, ANSWER_MARKER], [B, mine, "aar-1", answer]] as const) {
      const listed = (await call(viewer, "GET", "/runs", { query: { appId: "app-1", key: "default" } })).body["runs"];
      expect(listed).toMatchObject([{ id: own, output, conversationId: appConversation((viewer as { userId: string }).userId) }]);
      expect((await call(viewer, "GET", `/runs/${own}`)).body["run"]).toMatchObject({ output });
      expect((await call(viewer, "GET", `/runs/${other}`)).status).toBe(404);
      expect((await call(viewer, "POST", `/runs/${other}/cancel`)).status).toBe(404);
    }
  });
});
