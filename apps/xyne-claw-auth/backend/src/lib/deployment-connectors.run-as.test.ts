/** Who a call with the deployment's credentials runs as, through the real runner, executor and connectionActor. */
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../mcp/extra-connectors.js", () => ({
  EXTRA_CONNECTORS: {
    sharedToolListTypes: [],
    platformInternalTypes: [],
    globalConnectors: [],
    envCredentials: (type: string, orgId?: string | null) =>
      type !== "tools-x" ? undefined : orgId === "org-1" ? { connectionId: "env:tools-x", credentials: { baseUrl: "https://tools.example" } } : null,
  },
}));
vi.mock("../mcp/static-adapters.js", () => ({
  STATIC_ADAPTERS: { "tools-x": { type: "tools-x", transport: "http", credentialFields: [], healthCheck: { name: "ping", params: {} }, buildHttpUrl: () => ({ url: "https://tools.example", headers: {} }) } },
}));
vi.mock("../config.js", async (original) => {
  const { CONFIG } = await original<typeof import("../config.js")>();
  return { CONFIG: { ...CONFIG, clawDataPlaneUrl: "http://plane", clawEncryptionUrl: "http://enc" } };
});
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, set: async () => "OK", setex: async () => "OK", del: async () => 0 }) } }));
vi.mock("./service-assertion.js", async (original) => ({ ...(await original<object>()), serviceAuthHeaders: () => ({}) }));
const mint = vi.hoisted(() => vi.fn((_scope: { orgId: string; userId: string }) => "scope"));
vi.mock("./encryption-scope-token.js", async (original) => ({ ...(await original<object>()), mintEncryptionScopeToken: mint }));
const send = vi.hoisted(() => vi.fn());
vi.mock("./safe-fetch.js", async (original) => ({ ...(await original<object>()), internalFetch: send }));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "u1" ? { orgId: "org-1" } : null) },
    mcpServer: { findUnique: async () => ({ id: "srv-x", type: "tools-x", enabled: true }) },
  },
}));

const { runApprovedMcpWrite, storedConnectionHealth, storedConnectionTools } = await import("./mcp-connection-relay.js");

beforeEach(() => {
  mint.mockClear();
  send.mockReset().mockImplementation(async (_url: string, init: { body: string }) => {
    const { dispatch } = JSON.parse(init.body) as { dispatch: { action: string } };
    return Response.json({ result: dispatch.action === "list" ? { tools: [{ name: "find" }] } : { content: "done" } });
  });
});

const write = { serverType: "tools-x", tool: "do", params: {}, agentSlug: "helper", proof: undefined, claims: {} };

it("runs an approved write of a run the agent owns in the agent's org", async () => {
  const { result } = await runApprovedMcpWrite({ ...write, ownerUserId: "agent", actorUserId: "u1", agentOrgId: "org-1" } as never);
  expect(result.content).toBe("done");
  expect(mint.mock.calls[0]![0]).toMatchObject({ orgId: "org-1", userId: "agent" });
});

it("refuses it in an org the connector isn't configured for, whoever approves", async () => {
  await expect(runApprovedMcpWrite({ ...write, ownerUserId: "agent", actorUserId: "u1", agentOrgId: "org-2" } as never)).rejects.toThrow(/No tools-x connection/);
  expect(send).not.toHaveBeenCalled();
});

it("checks and lists an agent's connection as the person asking", async () => {
  const conn = { sessionUserId: "agent:ag-1:default", serverType: "tools-x", owner: "agent:ag-1:default", sealed: { scope: { org: "org-1", user: "agent", path: "p" }, handle: "h", ciphertext: "ct" } } as never;
  expect(await storedConnectionHealth("u1", conn, { deviceSignature: "s" })).toMatchObject({ healthy: true });
  expect(await storedConnectionTools("u1", conn, { deviceSignature: "s" })).toMatchObject([{ name: "find" }]);
  for (const [scope] of mint.mock.calls) expect(scope).toMatchObject({ orgId: "org-1", userId: "u1" });
});
