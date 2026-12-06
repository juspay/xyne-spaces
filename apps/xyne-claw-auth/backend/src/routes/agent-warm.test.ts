import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  agents: new Map<string, { slug: string; config: Record<string, unknown> | null }>(),
  claimed: new Set<string>(),
  warmed: [] as Array<[string, string]>,
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../middleware/agent-acl.js", () => ({
  getRequesterId: (req: { headers: Record<string, unknown> }) => req.headers["x-user-id"] as string | undefined,
  getOrgId: () => "org-1",
}));
vi.mock("../repositories/index.js", () => ({
  agentRepository: { findBySlugVisibleTo: vi.fn(async (slug: string) => state.agents.get(slug) ?? null) },
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: vi.fn(async (key: string) => {
        if (state.claimed.has(key)) return null;
        state.claimed.add(key);
        return "OK";
      }),
    }),
  },
}));
vi.mock("./mcp.js", () => ({
  warmMcpToolLists: vi.fn(async (userId: string, agentSlug: string) => {
    state.warmed.push([userId, agentSlug]);
    return 3;
  }),
}));

const { agentWarmRouter } = await import("./agent-warm.js");

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/agent-warm", agentWarmRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

afterEach(() => {
  state.agents.clear();
  state.claimed.clear();
  state.warmed.length = 0;
});

function warm(slug: string, userId?: string) {
  return fetch(`${base}/agent-warm/${slug}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(userId ? { "x-user-id": userId } : {}) },
  });
}

describe("agent warm-up", () => {
  it("warms the agent's tool lists for the user, in this process", async () => {
    state.agents.set("ask-ai", { slug: "ask-ai", config: null });
    const res = await warm("ask-ai", "user-1");
    expect(res.status).toBe(202);
    await vi.waitFor(() => expect(state.warmed).toEqual([["user-1", "ask-ai"]]));
  });

  it("warms a user and agent at most once per interval", async () => {
    state.agents.set("ask-ai", { slug: "ask-ai", config: null });
    await warm("ask-ai", "user-1");
    await vi.waitFor(() => expect(state.warmed).toHaveLength(1));
    const again = await warm("ask-ai", "user-1");
    expect(again.status).toBe(202);
    await new Promise((r) => setTimeout(r, 20));
    expect(state.warmed).toHaveLength(1);
  });

  it("refuses unknown agents, restricted agents and anonymous callers", async () => {
    state.agents.set("locked", { slug: "locked", config: { privacy: { mode: "whitelist", whitelist: ["someone-else"] } } });
    expect((await warm("missing", "user-1")).status).toBe(404);
    expect((await warm("locked", "user-1")).status).toBe(404);
    expect((await warm("missing")).status).toBe(401);
    await new Promise((r) => setTimeout(r, 20));
    expect(state.warmed).toHaveLength(0);
  });

});
