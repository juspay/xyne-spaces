import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /artifact-app-agents/runs against an in-memory prisma running the real ACL backstop and
 * the real conversation policy: an app's conversation is claimed for the person running the app
 * before the run starts, and a run never goes into one someone else owns.
 */

const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, dispatched: 0, runFor: undefined as undefined | ((body: Record<string, unknown>, who: { onTask: (marker: string) => Promise<void> }) => Promise<unknown>), planeDown: false, expired: false }));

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
  runFor: vi.fn(async (body, who) => { if (state.runFor) return state.runFor(body, who); state.dispatched += 1; throw new Error("no runtime in this test"); }),
  cancelRun: vi.fn(),
}));
vi.mock("../lib/callback-binding.js", () => ({ bindRun: vi.fn(async () => undefined) }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: async () => ({ providerConfigs: {}, providerOrder: [] }) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: async () => false }));
vi.mock("../lib/reveal-answer.js", () => ({
  revealForDelivery: async (_sid: string, p: { result: string }) => {
    if (state.planeDown) throw new Error("data plane down");
    return state.expired ? p : { ...p, result: "Revealed summary" };
  },
}));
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
const appConversation = (userId: string) => `app_app-1_${createHash("sha256").update(userId).digest("hex").slice(0, 12)}_default`;

async function run(p: Principal): Promise<number> {
  return (await call(p, "POST", "/runs")).status;
}

async function call(p: Principal, method: string, url: string): Promise<{ status: number; body: Record<string, any> }> {
  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let status = 200;
    const req = {
      method, url, originalUrl: url, path: url,
      headers: p.kind === "service" ? {} : { "x-user-id": p.userId, "x-org-id": p.orgId },
      body: { appId: "app-1", prompt: "go" }, query: {},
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
  state.dispatched = 0;
  state.runFor = undefined;
  state.planeDown = false;
  state.expired = false;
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
    expect(state.dispatched).toBe(0);
    expect(owners()).toEqual([`${appConversation("user-a")}:user-b`]);
  });

  it("writes the run's row before it is dispatched, and closes it when the run doesn't start", async () => {
    const marker = `⟦ref:r_${"a".repeat(24)}⟧`;
    let started = true;
    const atDispatch: unknown[] = [];
    state.runFor = async (body, who) => {
      await who.onTask(marker);
      atDispatch.push(state.tables["AgentRun"]!.at(-1)?.["sessionId"] === body["sessionId"]);
      return started ? { ok: true, sessionId: body["sessionId"], task: marker } : { ok: false, status: 503, error: "no" };
    };
    expect(await run(A)).toBe(202);
    expect(atDispatch).toEqual([true]);
    expect(state.tables["AgentRun"]).toMatchObject([{ userId: "user-a", triggerSource: "app", task: marker, status: "running", workspaceId: "ws-1" }]);

    state.tables["ArtifactAppAgentRun"] = [];
    state.tables["AgentRun"] = [];
    started = false;
    expect(await run(A)).toBe(502);
    expect(state.tables["AgentRun"]).toMatchObject([{ status: "failed" }]);
    expect(state.tables["ChatMessage"]!.at(-1)).toMatchObject({ role: "assistant", status: "failed" });
  });
});

describe("GET /artifact-app-agents/runs/:id", () => {
  it("shows the app the answer revealed in memory, or no output when the data plane can't or its reveal window passed", async () => {
    state.tables["ArtifactAppAgentRun"]!.push({ id: "aar-1", userId: "user-a", orgId: "org-1", appId: "app-1", sessionId: "sess-1", conversationId: "c-1", agentSlug: "helper", runKey: "default", prompt: "⟦ref:r_task⟧", status: "running", error: null, createdAt: new Date() });
    state.tables["AgentRun"]!.push({ id: "ar-1", sessionId: "sess-1", userId: "user-a", orgId: "org-1", agentSlug: "helper", conversationId: "c-1", status: "completed", result: "⟦ref:r_out⟧", metadata: null });
    expect((await call(A, "GET", "/runs/aar-1")).body["run"]).toMatchObject({ prompt: "", output: "Revealed summary" });
    state.expired = true;
    expect((await call(A, "GET", "/runs/aar-1")).body["run"]).toMatchObject({ output: null });
    state.planeDown = true;
    expect((await call(A, "GET", "/runs/aar-1")).body["run"]).toMatchObject({ output: null });
    expect(state.tables["AgentRun"]![0]!["result"]).toBe("⟦ref:r_out⟧");
  });
});
