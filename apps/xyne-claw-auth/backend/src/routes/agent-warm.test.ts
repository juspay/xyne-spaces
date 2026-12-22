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
// The real invoke policy (acl/policies/agent.ts) over the org's agents and their privacy.
vi.mock("../middleware/agent-acl.js", () => ({ isAgentAdmin: vi.fn(async () => false) }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findFirst: vi.fn(async ({ where }: { where: { slug: string } }) => state.agents.get(where.slug) ?? null),
      findUnique: vi.fn(async () => null),
    },
  },
}));
const { runAs } = await import("../acl/principal.js");
const { agentWarmRouter } = await import("./agent-warm.js");

let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = req.headers["x-user-id"] as string | undefined;
    if (!userId) return next();
    runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, next);
  });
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
    expect((await warm("missing")).status).toBe(403);
  });

});
