import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const state = vi.hoisted(() => ({
  agents: new Map<string, { slug: string; config: Record<string, unknown> | null }>(),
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
});

function warm(slug: string, userId?: string) {
  return fetch(`${base}/agent-warm/${slug}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(userId ? { "x-user-id": userId } : {}) },
  });
}

describe("agent warm-up", () => {
  it("accepts a warm-up for a visible agent without listing anything (only a run lists stored connections)", async () => {
    state.agents.set("ask-ai", { slug: "ask-ai", config: null });
    const res = await warm("ask-ai", "user-1");
    expect(res.status).toBe(202);
  });

  it("refuses unknown agents, restricted agents and anonymous callers", async () => {
    state.agents.set("locked", { slug: "locked", config: { privacy: { mode: "whitelist", whitelist: ["someone-else"] } } });
    expect((await warm("missing", "user-1")).status).toBe(404);
    expect((await warm("locked", "user-1")).status).toBe(404);
    expect((await warm("missing")).status).toBe(401);
  });

});
