import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { expect, it } from "vitest";

process.env["ENCRYPTION_KEY"] ||= randomBytes(32).toString("hex");
const { enterAs } = await import("../acl/principal.js");
const { runStartLimiter } = await import("./rate-limiters.js");

it("30 chat starts a minute for one person, on both routes together; another person isn't held up", async () => {
  const app = express();
  app.use((req, _res, next) => {
    const userId = String(req.headers["x-test-user"]);
    enterAs(req, { kind: "user", userId, ids: [userId], orgId: "org-1" }, next);
  });
  for (const path of ["/chat", "/stream"]) app.post(path, runStartLimiter, (_req, res) => void res.end());
  const server = app.listen(0);
  try {
    const start = async (path: string, user: string) =>
      (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "x-test-user": user } })).status;
    for (let i = 0; i < 30; i++) expect(await start(i % 2 ? "/chat" : "/stream", "user-a")).toBe(200);
    expect(await start("/chat", "user-a")).toBe(429);
    expect(await start("/stream", "user-a")).toBe(429);
    expect(await start("/chat", "user-b")).toBe(200);
  } finally {
    server.close();
  }
});
