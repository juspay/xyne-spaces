import type { NextFunction, Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userRow: null as null | { id: string; mcpServer: { type: string } },
  globalRow: null as null | { id: string },
  updates: [] as Array<{ table: string; id: string; data: unknown }>,
}));
const evictSession = vi.fn(async () => undefined);

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../lib/service-assertion.js", () => ({ requireService: () => (_req: Request, _res: Response, next: NextFunction) => next() }));
vi.mock("../mcp/runner.js", () => ({ evictSession }));
vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    userMcpConnection: {
      findFirst: vi.fn(async (a: { where: { userId: string } }) => (a.where.userId === "user-1" ? state.userRow : null)),
      update: vi.fn(async (a: { where: { id: string }; data: unknown }) => state.updates.push({ table: "user", id: a.where.id, data: a.data })),
    },
    globalMcpCredentials: {
      findFirst: vi.fn(async () => state.globalRow),
      update: vi.fn(async (a: { where: { id: string }; data: unknown }) => state.updates.push({ table: "global", id: a.where.id, data: a.data })),
    },
    agentMcpConnection: { findFirst: vi.fn(async () => null) },
    subagentMcpConnection: { findFirst: vi.fn(async () => null) },
  },
}));

const { mcpCredentialsInternalRouter } = await import("./mcp-credentials-internal.js");

type Layer = { route?: { path: string; stack: Array<{ handle: (req: Request, res: Response, next: NextFunction) => unknown }> } };
const handler = (mcpCredentialsInternalRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/store")!.route!.stack.at(-1)!.handle;

async function store(body: unknown) {
  const status = vi.fn();
  const json = vi.fn();
  const res = { status, json } as unknown as Response;
  status.mockReturnValue(res);
  json.mockReturnValue(res);
  await handler({ body } as Request, res, vi.fn());
  return { status: status.mock.calls[0]?.[0] ?? 200, body: json.mock.calls[0]?.[0] };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.userRow = { id: "conn-1", mcpServer: { type: "github" } };
  state.globalRow = { id: "g-1" };
  state.updates = [];
});

describe("POST /internal/mcp-credentials/store", () => {
  it("writes the re-sealed ciphertext to the row its scope names and evicts the user's sessions", async () => {
    const out = await store({ scope: { org: "org-1", sub: "user-1", path: "creds/mcp/user/srv-1" }, ciphertext: "ct-2" });
    expect(out.status).toBe(200);
    expect(state.updates).toEqual([{ table: "user", id: "conn-1", data: { encryptedCreds: "ct-2", iv: null, authTag: null } }]);
    expect(evictSession).toHaveBeenCalledWith("user-1", "github");
  });

  it("writes an org row only for its own org", async () => {
    expect((await store({ scope: { org: "org-1", sub: "org", path: "creds/mcp/global/srv-1" }, ciphertext: "ct" })).status).toBe(200);
    expect(state.updates).toHaveLength(1);
  });

  it("refuses a scope that doesn't match the row's own (another org, owner or path shape)", async () => {
    for (const scope of [
      { org: "org-2", sub: "user-1", path: "creds/mcp/user/srv-1" },
      { org: "org-1", sub: "org", path: "creds/mcp/user/srv-1" },
      { org: "org-1", sub: "user-1", path: "creds/mcp/user/srv-1/extra" },
      { org: "org-1", sub: "user-1", path: "creds/user/openai" },
      { org: "org-1", sub: "agent", agt: "a-1", path: "creds/mcp/agent/srv-1/default" },
    ]) {
      expect((await store({ scope, ciphertext: "ct" })).status, scope.path).toBe(404);
    }
    expect(state.updates).toEqual([]);
  });

  it("refuses a malformed body", async () => {
    expect((await store({ scope: { org: "o", sub: "u", path: "creds/mcp/user/s" } })).status).toBe(400);
    expect((await store({ scope: { org: "o", sub: "u", path: "p" }, ciphertext: "c", extra: 1 })).status).toBe(400);
  });
});
