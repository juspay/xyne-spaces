import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * POST /artifact-app-agents/runs against an in-memory prisma running the real ACL backstop and
 * the real conversation policy: an app's conversation is claimed for the person running the app
 * before the run starts, and a run never goes into one someone else owns.
 */

const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>>, dispatched: 0 }));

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
  runFor: vi.fn(async () => { state.dispatched += 1; throw new Error("no runtime in this test"); }),
  cancelRun: vi.fn(),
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
  const send = () => new Promise<number>((resolve, reject) => {
    let status = 200;
    const req = {
      method: "POST", url: "/runs", originalUrl: "/runs", path: "/runs",
      headers: p.kind === "service" ? {} : { "x-user-id": p.userId, "x-org-id": p.orgId },
      body: { appId: "app-1", prompt: "go" }, query: {},
    } as unknown as Request;
    const res = {
      headersSent: false,
      status(code: number) { status = code; return this; },
      setHeader() { return this; },
      json() { resolve(status); return this; },
    } as unknown as Response;
    (artifactAppAgentsRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err ? reject(err) : resolve(404)));
  });
  return runAs(p, send);
}

const owners = () => (state.tables["Conversation"] ?? []).map((c) => `${String(c["id"])}:${String(c["ownerUserId"])}`).sort();

beforeEach(() => {
  state.dispatched = 0;
  state.tables = {
    ArtifactApp: [{ id: "app-1", ownerUserId: "user-a", workspaceId: "ws-1", orgId: "org-1", isArchived: false, visibility: "workspace", publishedVersionId: null }],
    ArtifactAppVersion: [],
    Agent: [{ id: "ag-1", orgId: "org-1", slug: "helper", name: "Helper", description: "", color: "#000", enabled: true, scope: "global", config: {} }],
    ArtifactAppAgentRun: [],
    AgentRun: [],
    Conversation: [],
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

});
