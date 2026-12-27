import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const store = new Map<string, string>();
const redis = {
  get: async (k: string) => store.get(k) ?? null,
  set: async (k: string, v: string) => {
    store.set(k, v);
    return "OK";
  },
};
vi.mock("../../redis.js", () => ({ redisService: { getConnection: () => redis } }));
vi.mock("../../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32), selfUrl: "https://claw.test", frontendUrl: "https://claw.test/claw/", spacesAppUrl: "https://spaces.test/" } }));
vi.mock("../../middleware/rate-limiters.js", () => ({ oauthLimiter: (_req: unknown, _res: unknown, next: () => void) => next() }));
const getWorkspaceIdForUser = vi.fn(async (_userId: string): Promise<string | null> => "ws");
vi.mock("../../lib/spaces-db.js", () => ({ getWorkspaceIdForUser }));

const { connectRouter, mintConnectLink } = await import("./connect.js");

const target = { channel: "whatsapp-cloud", connectedSurfaceId: "acc", accountKey: "acct_1", chatId: "919", senderId: "919", isGroup: false } as const;
let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use("/claw/api/v1/surfaces/:channel", connectRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  store.clear();
});

const local = (url: string) => url.replace("https://claw.test", base);

describe("connect links", () => {
  it("opens the dashboard connector for browser approval", async () => {
    const url = await mintConnectLink({ userId: "u1", serverType: "google", target });
    expect(url).toMatch(/^https:\/\/claw\.test\/claw\/api\/v1\/surfaces\/whatsapp-cloud\/connect\/[A-Za-z0-9_-]+$/);
    const res = await fetch(local(url), { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://spaces.test/ws/ai/library/mcp/google");
    expect(getWorkspaceIdForUser).toHaveBeenCalledWith("u1");
    const done = await fetch(`${local(url)}/done`);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("Head back to the chat");
  });

  it("opens the connector list when no workspace is available", async () => {
    getWorkspaceIdForUser.mockResolvedValueOnce(null);
    const url = await mintConnectLink({ userId: "u1", serverType: "google", target });
    const res = await fetch(local(url), { redirect: "manual" });
    expect(res.headers.get("location")).toBe("https://claw.test/claw/v3/mcp");
  });

  it("sends connectors without a provider sign-in to the connector page", async () => {
    const url = await mintConnectLink({ userId: "u1", serverType: "jira", target });
    const res = await fetch(local(url), { redirect: "manual" });
    expect(res.headers.get("location")).toBe("https://spaces.test/ws/ai/library/mcp/jira");
  });

  it("refuses an unknown token, or one used on another channel's path", async () => {
    expect((await fetch(`${base}/claw/api/v1/surfaces/whatsapp-cloud/connect/${"a".repeat(22)}`)).status).toBe(410);
    const url = await mintConnectLink({ userId: "u1", serverType: "google", target });
    expect((await fetch(local(url).replace("/whatsapp-cloud/", "/whatsapp/"))).status).toBe(410);
  });
});
