/** What a run may call, on the real /mcp/call and /actions/sign handlers: its agent's selection, the agent's stored denials and the run's kind. */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(async () => {
  const { randomBytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= randomBytes(32).toString("hex");
});
const m = vi.hoisted(() => ({
  agent: null as Record<string, unknown> | null,
  orgAsked: undefined as string | undefined,
  readAs: undefined as unknown,
  session: null as Record<string, unknown> | null,
  runRow: null as Record<string, unknown> | null,
  inOrg: true,
}));

vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => {
  const none = { findUnique: async () => null, findFirst: async () => null, findMany: async () => [] };
  const models: Record<string, object> = {
    user: { ...none, findUnique: async () => (m.inOrg ? { orgId: "org-1" } : null) },
    agent: {
      ...none,
      findUnique: async ({ where }: { where: { orgId_slug?: { orgId: string } } }) => {
        m.orgAsked = where.orgId_slug?.orgId;
        m.readAs = (await import("../acl/principal.js")).currentPrincipal();
        return m.agent;
      },
    },
    agentRun: {
      ...none,
      // As the ACL backstop: an agent's own run reads only its own agent's row.
      findUnique: async () => {
        const p = (await import("../acl/principal.js")).currentPrincipal();
        return p?.kind === "run" && p.agentSlug !== m.runRow?.["agentSlug"] ? null : m.runRow;
      },
    },
    organization: { ...none, findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id }) },
  };
  return { prisma: new Proxy({}, { get: (_t, model: string) => models[model] ?? none }) };
});
vi.mock("../redis.js", async (importOriginal) => ({ ...(await importOriginal<object>()), redisService: { getConnection: () => new Proxy({}, { get: () => async () => null }) } }));
vi.mock("./webhook.js", () => ({ getSession: async () => m.session }));
vi.mock("../mcp/connector-definitions.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveConnectorDefinitionForUser: async () => undefined,
}));

const { listSessionMcpTools } = await import("./mcp.js");
const { mcpRouter } = (await import("./mcp.js")) as unknown as { mcpRouter: { stack: Array<{ route?: { path: string; stack: Array<{ handle: (req: Request, res: Response) => unknown }> } }> } };
const { runAs } = await import("../acl/principal.js");
const { agentPrincipal, runPrincipal } = await import("../acl/identity.js");

/** The route's own handler: the token and guard before it have their own tests. */
function post(path: "/:sessionId/mcp/call" | "/:sessionId/actions/sign", body: object, userId = "user-1", principal = agentPrincipal("org-9", "helper", "s1")) {
  const handler = mcpRouter.stack.find((l) => l.route?.path === path)!.route!.stack.at(-1)!.handle;
  return new Promise<{ status: number; body: { success: boolean; error?: string; data?: Record<string, unknown> } }>((resolve) => {
    let status = 200;
    const res = { locals: {}, status: (code: number) => ((status = code), res), json: (b: never) => (resolve({ status, body: b }), res) } as unknown as Response;
    const req = { params: { sessionId: "s1" }, session: { userId, sessionId: "s1", agentSlug: "helper" }, headers: {}, body } as unknown as Request;
    void runAs(principal, () => handler(req, res));
  });
}
const fetchPage = { serverType: "mcp-builtin", tool: "webfetch", permission: "allow", argsWithheld: true };
const agentWith = (config: object) => ({ id: "ag-1", slug: "helper", orgId: "org-1", delegationTier: "standard", config });

beforeEach(() => {
  m.agent = agentWith({ tools: { custom: ["webfetch"] } });
  m.session = { triggerSource: "chat" };
  m.runRow = null;
  m.inOrg = true;
});

describe("/mcp/call", () => {
  it("runs a tool the agent has", async () => {
    expect((await post("/:sessionId/mcp/call", fetchPage)).body.data).toHaveProperty("dispatch");
  });

  it("runs Spaces' tools on app-tools only where the listing offers them: under the app-mode swap", async () => {
    m.agent = agentWith({ tools: { direct: ["xyne-spaces-app-tools__spaces-messages", "xyne-spaces-app-tools__apps-send-message"] } });
    const call = (tool: string) => post("/:sessionId/mcp/call", { serverType: "xyne-spaces-app-tools", tool, argsWithheld: true });
    expect(await call("spaces-messages")).toMatchObject({ status: 403 });
    expect((await call("apps-send-message")).status).not.toBe(403);
    expect(await post("/:sessionId/actions/sign", { serverType: "xyne-spaces-app-tools", tool: "spaces-create-ticket", params: {} })).toMatchObject({ status: 403 });
  });

  it("refuses a tool the agent doesn't have, and every tool when the agent isn't found", async () => {
    m.agent = agentWith({ tools: { custom: ["other"] } });
    expect((await post("/:sessionId/mcp/call", fetchPage)).status).toBe(403);
    m.agent = null;
    expect((await post("/:sessionId/mcp/call", fetchPage)).status).toBe(403);
  });

  it("runs nothing once the run's person is no longer in the org, and says why", async () => {
    m.inOrg = false;
    expect(await post("/:sessionId/mcp/call", fetchPage)).toMatchObject({ status: 403, body: { error: expect.stringContaining("no longer in the run's org") } });
  });

  it("finds the agent of its own run without a Spaces app by the run's row", async () => {
    m.runRow = { userId: "agent", orgId: "org-9", agentSlug: "caller" };
    const principal = await runPrincipal({ sid: "s1", uid: "agent", aslug: "helper", org: "org-9" } as Parameters<typeof runPrincipal>[0]);
    expect((await post("/:sessionId/mcp/call", fetchPage, "agent", principal)).body.data).toHaveProperty("dispatch");
    expect(m.orgAsked).toBe("org-9");
    expect(m.readAs).toMatchObject({ kind: "run", orgId: "org-9", agentSlug: "helper" });
  });

  it.each([
    ["the agent's stored settings", { tools: { custom: ["webfetch"] }, toolPermissions: { "mcp-builtin__webfetch": "deny" } }, "allow"],
    ["the run", { tools: { custom: ["webfetch"] } }, "deny"],
  ])("blocks a tool denied by %s", async (_by, config, permission) => {
    m.agent = agentWith(config);
    const { body } = await post("/:sessionId/mcp/call", { ...fetchPage, permission });
    expect(body.data).toEqual({ content: expect.stringContaining("Blocked"), isError: true });
  });

  it.each([
    ["xyne-spaces", "apps-send-message", "xyne-spaces-app-tools__apps-send-message"],
    ["xyne-spaces-app-tools", "spaces-send-message", "xyne-spaces__apps-send-message"],
    ["knowledge-base", "kb-search", "knowledge-base__kb-search"],
  ])("blocks %s %s when the agent denies %s", async (serverType, tool, key) => {
    m.agent = { ...agentWith({ toolPermissions: { [key]: "deny" } }), delegationTier: "orchestrator" };
    const { body } = await post("/:sessionId/mcp/call", { serverType, tool, permission: "allow", argsWithheld: true });
    expect(body.data).toEqual({ content: expect.stringContaining("Blocked"), isError: true });
  });

  it("treats an agent's own run as a proactive one by its row when its session doesn't say", async () => {
    const row = { userId: "agent", orgId: "org-9", agentSlug: "caller" };
    for (const session of [null, {}]) {
      m.session = session;
      m.runRow = { ...row, triggerSource: "proactivity" };
      expect((await post("/:sessionId/mcp/call", fetchPage, "agent")).body.data).toEqual({ needArgs: "proactivity" });
      m.runRow = { ...row, triggerSource: "automation" };
      expect((await post("/:sessionId/mcp/call", fetchPage, "agent")).body.data).toHaveProperty("dispatch");
    }
  });
});

it("lists no tools when the run's agent isn't found", async () => {
  m.agent = null;
  expect(await runAs(agentPrincipal("org-9", "helper", "s1"), () => listSessionMcpTools({ userId: "user-1", sessionId: "s1", agentSlug: "helper" }))).toEqual({ data: [] });
});

describe("/actions/sign", () => {
  it("signs a connector's write only when the agent has the tool", async () => {
    expect(await post("/:sessionId/actions/sign", { serverType: "github", tool: "create_issue", params: {} })).toMatchObject({ status: 403, body: { error: "MCP tool is not enabled for this agent" } });
    m.agent = agentWith({ tools: { direct: ["github__create_issue"] } });
    // Past that check: this test has no connector behind it.
    expect((await post("/:sessionId/actions/sign", { serverType: "github", tool: "create_issue", params: {} })).status).toBe(400);
  });

  it("signs Claw's own write tools as before", async () => {
    expect((await post("/:sessionId/actions/sign", { serverType: "agent-tools", tool: "create-skill", params: { name: "x" } })).body.data).toHaveProperty("signature");
  });
});
