import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireClawAuthOrRuntime, requireClawAuthService } from "../src/middleware/auth.js";
import { signServiceAssertion, verifyServiceAssertion } from "../src/service-assertion.js";

// The replay check then keeps its list in memory.
vi.hoisted(() => void delete process.env["REDIS_HOST"]);

const SRC = join(import.meta.dirname, "../src");
const GUARDS: unknown[] = [requireClawAuthService, requireClawAuthOrRuntime];

/** What main.ts does with the app besides mounting the routers of src/routes. */
const REST = [
  "const app",
  "app.use(express.json",
  "app.use(usageScopeMiddleware",
  'app.get("/health"',
  'app.get("/healthz/ready"',
  "const server = app.listen(SERVER.port",
  "export { app",
];

type Layer = { handle: { name: string }; route?: { path: string; stack: Array<{ method: string; handle: { name: string } }> } };
const isRouter = (v: unknown): v is { stack: Layer[] } => typeof v === "function" && Array.isArray((v as unknown as { stack?: unknown }).stack);

/** Every router of src/routes, by the name main.ts imports it under. */
async function routers(): Promise<Map<string, { stack: Layer[] }>> {
  const found = new Map<string, { stack: Layer[] }>();
  for (const file of readdirSync(join(SRC, "routes"))) {
    if (!file.endsWith(".ts")) continue;
    const module = (await import(join(SRC, "routes", file))) as Record<string, unknown>;
    for (const [name, value] of Object.entries(module)) if (isRouter(value)) found.set(name, value);
  }
  return found;
}

test("every route is for claw-auth, or claw-auth and the runtime's own pods", async () => {
  const open: string[] = [];
  let routes = 0;
  const found = await routers();
  for (const [name, router] of found) {
    for (const layer of router.stack) {
      routes += 1;
      // A path's methods each have handlers of their own; anything but a plain route isn't looked into.
      const byMethod = Map.groupBy(layer.route?.stack ?? [], (l) => l.method);
      const chains = layer.route ? [...byMethod.values()].map((ls) => ls.map((l) => l.handle)) : [[]];
      for (const handlers of chains) {
        const guard = handlers.findIndex((h) => GUARDS.includes(h));
        // Only the check of the path's exact form may come before the caller's.
        if (guard < 0 || handlers.slice(0, guard).some((h) => h.name !== "exactPathOnly")) open.push(`${name} ${layer.route?.path ?? "(use)"}`);
      }
    }
  }
  expect(open).toEqual([]);
  expect(routes).toBeGreaterThan(30);

  // main.ts itself answers only the health checks, and mounts only those routers.
  const lines = readFileSync(join(SRC, "main.ts"), "utf8").split("\n").filter((line) => /\bapp\b/.test(line)).map((line) => line.trim());
  const mounted = lines.flatMap((line) => /^app\.use\((\w+)\);$/.exec(line)?.[1] ?? []).filter((name) => found.has(name));
  expect(mounted.sort()).toEqual([...found.keys()].sort());
  const rest = lines.filter((line) => !mounted.some((name) => line === `app.use(${name});`)).map((line) => /^(.*?\bapp\b(?:\.\w+\([^,)(]*)?)/.exec(line)?.[1]);
  expect(rest).toEqual(REST);
}, 120_000);

describe("a service assertion", () => {
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const others = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const time = () => Math.floor(Date.now() / 1000);
  let jti = 0;
  const claims = (now = time()) => ({ iss: "xyne-claw-auth", aud: "xyne-claw", htm: "POST", htu: "/run", iat: now, exp: now + 60, jti: `j${jti++}` });
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const assertion = (change: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key = keys.privateKey) => {
    const input = `${part({ alg: "ES256", typ: "xyne-service+jwt", kid: "k1", ...header })}.${part({ ...claims(), ...change })}`;
    return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  };
  const verify = (raw: unknown) => verifyServiceAssertion(raw, { allow: ["xyne-claw-auth"], method: "POST", path: "/run?x=1", now: time() });

  beforeEach(() => {
    vi.stubEnv("CLAW_SERVICE_PUBLIC_KEYS", JSON.stringify({ k1: keys.publicKey.export({ type: "spki", format: "pem" }) }));
    vi.stubEnv("CLAW_RUNTIME_PRIVATE_KEY", keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  });

  test("from claw-auth for this request is taken", () => {
    expect(verify(assertion())).toMatchObject({ iss: "xyne-claw-auth" });
  });

  const refused: Array<[string, () => unknown, string?]> = [
    ["missing", () => undefined],
    ["malformed", () => "a.b"],
    ["malformed", () => assertion({ jti: "" }), "no id"],
    ["wrong-type", () => assertion({}, { typ: "JWT" })],
    ["wrong-type", () => assertion({}, { alg: "none" }), "no algorithm"],
    ["issuer-not-allowed", () => assertion({ iss: "xyne-claw" })],
    ["unknown-key", () => assertion({}, { kid: "k2" })],
    ["bad-signature", () => assertion({}, {}, others.privateKey)],
    ["bad-signature", () => assertion().replace(/\.[^.]+\./, `.${part({ ...claims(), htu: "/clear-session" })}.`), "changed after signing"],
    ["wrong-audience", () => assertion({ aud: "xyne-claw-data-plane" })],
    ["expired", () => assertion({ iat: time() - 120, exp: time() - 60 })],
    ["expired", () => assertion({ iat: time() + 60, exp: time() + 90 }), "not yet valid"],
    ["lifetime-too-long", () => assertion({ exp: time() + 3600 })],
    ["not-bound-to-request", () => assertion({ htm: "GET" })],
    ["not-bound-to-request", () => assertion({ htu: "/clear-session" }), "another path"],
  ];
  test.each(refused.map(([reason, raw, what = ""]) => ({ reason, raw, what })))("is refused as $reason $what", ({ reason, raw }) => {
    expect(verify(raw())).toBe(reason);
  });

  /** What the guard answers: a status, or "next". */
  const ask = (guard: typeof requireClawAuthService, raw?: string) =>
    new Promise<number | "next">((resolve) => {
      const res = { status: (code: number) => (resolve(code), { json: () => undefined }) };
      const req = { method: "POST", originalUrl: "/run", headers: raw ? { "x-service-assertion": raw } : {} };
      void guard(req as unknown as Request, res as unknown as Response, () => resolve("next"));
    });

  test("passes once", async () => {
    const raw = assertion();
    expect(await ask(requireClawAuthService, raw)).toBe("next");
    expect(await ask(requireClawAuthService, raw)).toBe(401);
    expect(await ask(requireClawAuthService)).toBe(401);
  });

  test("of the runtime itself passes only where its pods may call", async () => {
    const own = () => signServiceAssertion("xyne-claw", "POST", "/run");
    expect(await ask(requireClawAuthService, own())).toBe(401);
    expect(await ask(requireClawAuthOrRuntime, own())).toBe("next");
  });
});
