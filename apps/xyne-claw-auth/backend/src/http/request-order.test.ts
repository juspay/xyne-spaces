/** What is checked before a request's body is read, on the real app (http/routes.ts mountRoutes). */
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// One test makes hundreds of calls.
vi.setConfig({ testTimeout: 60_000 });

await vi.hoisted(async () => {
  const { randomBytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= randomBytes(32).toString("hex");
});
vi.mock("../db.js", () => ({ prisma: {} }));
// Hundreds of unreadable bodies are sent on purpose.
vi.mock("../logger.js", async (original) => ({
  ...(await original<typeof import("../logger.js")>()),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { CONFIG } = await import("../config.js");
const { mountRoutes } = await import("./routes.js");

const keys = Object.fromEntries(["xyne-spaces", "xyne-claw", "xyne-claw-data-plane"].map((iss) => [iss, generateKeyPairSync("ec", { namedCurve: "prime256v1" })]));
const pem = (iss: string) => ({ k1: keys[iss]!.publicKey.export({ type: "spki", format: "pem" }).toString() });
Object.assign(CONFIG, { spacesDelegationPublicKeys: pem("xyne-spaces"), clawRuntimePublicKeys: pem("xyne-claw"), clawDataPlanePublicKeys: pem("xyne-claw-data-plane") });

const BASE = "/claw/api/v1";
let origin = "";
let address = "";
let addresses = 0;
const app = express();
app.set("trust proxy", 1);
mountRoutes(app);
app.post(`${BASE}/probe`, (req, res) => {
  res.json({ body: req.body as unknown, raw: (req as unknown as { rawBody?: Buffer }).rawBody?.toString() });
});
const server = createServer(app);

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
// Each test calls from an address of its own.
beforeEach(() => {
  address = `10.0.0.${++addresses}`;
});

/** A body that is read answers anything but 401 and 429: it isn't JSON. */
const post = (path: string, headers: Record<string, string> = {}, body = "{ not json") =>
  fetch(`${origin}${path}`, { method: "POST", headers: { "x-forwarded-for": address, "content-type": "application/json", ...headers }, body });

function token(iss: string, typ: string, more: object): string {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "ES256", typ, kid: "k1" })}.${b64({ iss, aud: "xyne-claw-auth", iat: now, exp: now + 60, jti: randomUUID(), ...more })}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key: keys[iss]!.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
const service = (iss: string, path: string) => ({ "x-service-assertion": token(iss, "xyne-service+jwt", { htm: "POST", htu: path }) });

/** How many of `n` calls answered each status. */
async function statuses(n: number, one: () => Promise<globalThis.Response>): Promise<Record<number, number>> {
  const out: Record<number, number> = {};
  for (let i = 0; i < n; i += 1) {
    const res = await one();
    await res.arrayBuffer();
    out[res.status] = (out[res.status] ?? 0) + 1;
  }
  return out;
}

describe("a request's body", () => {
  it("reaches the route parsed and as sent", async () => {
    const res = await post(`${BASE}/probe`, {}, '{ "a": 1 }');
    expect(await res.json()).toEqual({ body: { a: 1 }, raw: '{ "a": 1 }' });
  });

  it("is not read outside the API's path", async () => {
    expect((await post("/claw/api/other")).status).toBe(404);
  });

  it("is not read once the caller is over the API limit", async () => {
    const got = await statuses(601, () => post(`${BASE}/probe`));
    expect(got[429]).toBe(1);
  });

  it("of a webhook call is read only when the runtime or Spaces signed it", async () => {
    const event = `${BASE}/webhook/app/app-1`;
    for (const headers of [{}, { "x-spaces-event": "not.a.token" }, service("xyne-spaces", `${BASE}/other`)]) {
      expect((await post(event, headers as Record<string, string>)).status).toBe(401);
    }
    // Read, and then found not to be JSON.
    const read = (await post(`${BASE}/probe`)).status;
    const signed = [
      [event, { "x-spaces-event": token("xyne-spaces", "claw-event+jwt", { sub: "user-a", ws: "ws-1", app: "app-1", bh: "00" }) }],
      [`${BASE}/webhook/automation`, service("xyne-spaces", `${BASE}/webhook/automation`)],
      [`${BASE}/webhook/result`, service("xyne-claw", `${BASE}/webhook/result`)],
    ] as const;
    for (const [path, headers] of signed) expect((await post(path, headers)).status, path).toBe(read);
  });

  it("of signed webhook calls is never held back, and unsigned ones are counted", async () => {
    const path = `${BASE}/webhook/automation`;
    expect((await statuses(610, () => post(path, service("xyne-spaces", path))))[429]).toBeUndefined();
    expect(await statuses(601, () => post(path))).toEqual({ 401: 600, 429: 1 });
  });

  it("answers 400 when it can't be read as JSON", async () => {
    const res = await post(`${BASE}/probe`);
    expect([res.status, await res.json()]).toEqual([400, { success: false, error: "Invalid request body" }]);
  });

  it("may be 2 MB from a signed caller, and asks any other to sign in", async () => {
    const path = `${BASE}/probe`;
    const large = JSON.stringify({ a: "x".repeat(2 * 1024 * 1024) });
    const refused = await post(path, {}, large);
    expect([refused.status, await refused.json()]).toEqual([401, { success: false, error: "Authentication required" }]);
    const session = { cookie: `xyne_last_workspace=ws-1; xyne_claw_ws-1_token=${token("xyne-spaces", "xyne-claw-session+jwt", { sub: "user-a", ws: "ws-1", sid: "s-1" })}` };
    const delegation = { "x-spaces-delegation": token("xyne-spaces", "xyne-spaces-delegation+jwt", { sub: "user-a" }) };
    for (const headers of [session, delegation, service("xyne-spaces", path), service("xyne-claw", path)] as Record<string, string>[]) {
      expect((await post(path, headers, large)).status).toBe(200);
    }
  });
});

describe("the API limit", () => {
  it("counts another service's calls apart from everyone at its address", async () => {
    const path = `${BASE}/probe`;
    expect((await statuses(610, () => post(path, service("xyne-spaces", path), "{}")))[429]).toBeUndefined();
    expect((await post(path, {}, "{}")).status).toBe(200);
  });

  it("counts a call signed for another path by its address", async () => {
    const path = `${BASE}/probe`;
    expect(await statuses(601, () => post(path, service("xyne-spaces", `${BASE}/other`), "{}"))).toEqual({ 200: 600, 429: 1 });
  });

  it("never holds back the calls of the runtime and the data plane", async () => {
    const path = `${BASE}/probe`;
    for (const iss of ["xyne-claw", "xyne-claw-data-plane"]) {
      expect(await statuses(610, () => post(path, service(iss, path), "{}")), iss).toEqual({ 200: 610 });
      expect((await post(path, service(iss, path), "{}")).headers.get("ratelimit-limit"), iss).toBeNull();
    }
  });
});
