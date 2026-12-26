/** Health answers anyone; any other request's body is read only for a caller that signed it. */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import type express from "express";
import { afterAll, expect, it } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();
const clawAuth = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
process.env["CLAW_SERVICE_PUBLIC_KEYS"] = JSON.stringify({ "auth-1": clawAuth.publicKey.export({ type: "spki", format: "pem" }) });
const { createApp } = await import("../src/app.js");
const { requireService, signServiceAssertion } = await import("../src/service-assertion.js");

let draining = false;
const app = createApp(() => draining, () => ({ activeRuns: 1, activeSessionIds: ["s1"] }));
app.post("/echo", requireService("xyne-claw", "xyne-claw-auth"), (req, res) => void res.json(req.body));
app.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => void res.status(400).end());
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
afterAll(() => void server.close());

const at = (path: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
const post = (body: string, assertion?: string) =>
  fetch(at("/echo"), { method: "POST", headers: { "content-type": "application/json", ...(assertion ? { "x-service-assertion": assertion } : {}) }, body });

function clawAuthAssertion(): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${part({ alg: "ES256", typ: "xyne-service+jwt", kid: "auth-1" })}.${part({ iss: "xyne-claw-auth", aud: "xyne-claw", iat: now, exp: now + 60, jti: randomUUID(), htm: "POST", htu: "/echo" })}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key: clawAuth.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

it("answers health and readiness without a signature", async () => {
  expect((await fetch(at("/health"))).status).toBe(200);
  const ready = await fetch(at("/healthz/ready"));
  expect([ready.status, await ready.json()]).toEqual([200, { status: "ready", service: "xyne-claw", activeRuns: 1, activeSessionIds: ["s1"] }]);
  draining = true;
  expect((await fetch(at("/healthz/ready"))).status).toBe(503);
  draining = false;
});

it("answers 401 without reading the body of an unsigned request", async () => {
  expect((await post("{broken")).status).toBe(401);
  expect((await post("{broken", signServiceAssertion("xyne-claw", "POST", "/other"))).status).toBe(401);
  expect((await post("{broken", signServiceAssertion("xyne-claw", "POST", "/echo"))).status).toBe(400);
});

it("lets a request signed by claw-auth or another runtime pod through, once", async () => {
  for (const assertion of [clawAuthAssertion(), signServiceAssertion("xyne-claw", "POST", "/echo")]) {
    const first = await post('{"a":1}', assertion);
    expect([first.status, await first.json()]).toEqual([200, { a: 1 }]);
    expect((await post('{"a":1}', assertion)).status).toBe(401);
  }
});
