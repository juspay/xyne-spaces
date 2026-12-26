import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";

const pem = (k: KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" } as never).toString();
const claw = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const runtime = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const spaces = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const stranger = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

const m = vi.hoisted(() => ({ seen: new Set<string>(), redisDown: false }));
vi.mock("../config.js", () => ({
  CONFIG: {
    clawServicePrivateKey: "", clawServiceKeyId: "claw-1",
    spacesDelegationPublicKeys: {} as Record<string, string>,
    clawRuntimePublicKeys: {} as Record<string, string>,
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (k: string) => {
        if (m.redisDown) throw new Error("down");
        if (m.seen.has(k)) return null;
        m.seen.add(k);
        return "OK";
      },
      get: async () => "another call's value",
    }),
  },
}));

import express from "express";
import type { AddressInfo } from "node:net";
import { CONFIG } from "../config.js";
import { installParsers } from "../http/parsers.js";
import { authenticateCaller, queryHash, requireDataPlaneSave, requireService, serviceAuthHeaders, signServiceAssertion, signedBody, signedQuery, verifyServiceAssertion } from "./service-assertion.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function forge(key: ReturnType<typeof generateKeyPairSync>["privateKey"], claims: Record<string, unknown>, header: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = { alg: "ES256", typ: "xyne-service+jwt", kid: "runtime-1", ...header };
  const p = { iss: "xyne-claw", aud: "xyne-claw-auth", iat: now, exp: now + 60, jti: randomUUID(), htm: "POST", htu: "/claw/api/v1/internal/sessions/s1", ...claims };
  const input = `${b64(h)}.${b64(p)}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key: key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}
const opts = { allow: ["xyne-claw"] as const, method: "POST", path: "/claw/api/v1/internal/sessions/s1" };

beforeEach(() => {
  m.seen.clear(); m.redisDown = false;
  Object.assign(CONFIG, {
    clawServicePrivateKey: pem(claw.privateKey, "pkcs8"),
    clawRuntimePublicKeys: { "runtime-1": pem(runtime.publicKey, "spki") },
    spacesDelegationPublicKeys: { "spaces-1": pem(spaces.publicKey, "spki") },
  });
});

describe("service assertions", () => {
  it("accepts the runtime's signed, request-bound assertion", () => {
    expect(verifyServiceAssertion(forge(runtime.privateKey, {}), opts)).toMatchObject({ iss: "xyne-claw" });
  });

  it("refuses a key that isn't that issuer's (no cross-signing, no stranger keys)", () => {
    expect(verifyServiceAssertion(forge(stranger.privateKey, {}), opts)).toBe("bad-signature");
    // Spaces' key claiming to be the runtime
    expect(verifyServiceAssertion(forge(spaces.privateKey, {}, { kid: "spaces-1" }), opts)).toBe("unknown-key");
  });

  it("refuses issuers the route doesn't allow, other audiences, types and requests", () => {
    expect(verifyServiceAssertion(forge(spaces.privateKey, { iss: "xyne-spaces" }, { kid: "spaces-1" }), opts)).toBe("issuer-not-allowed");
    expect(verifyServiceAssertion(forge(runtime.privateKey, { aud: "xyne-spaces" }), opts)).toBe("wrong-audience");
    expect(verifyServiceAssertion(forge(runtime.privateKey, {}, { typ: "JWT" }), opts)).toBe("wrong-type");
    expect(verifyServiceAssertion(forge(runtime.privateKey, {}, { alg: "HS256" }), opts)).toBe("wrong-type");
    expect(verifyServiceAssertion(forge(runtime.privateKey, { htu: "/claw/api/v1/internal/sessions/other" }), opts)).toBe("not-bound-to-request");
    expect(verifyServiceAssertion(forge(runtime.privateKey, { htm: "GET" }), opts)).toBe("not-bound-to-request");
  });

  it("refuses expired and long-lived assertions", () => {
    const now = Math.floor(Date.now() / 1000);
    expect(verifyServiceAssertion(forge(runtime.privateKey, { iat: now - 600, exp: now - 500 }), opts)).toBe("expired");
    expect(verifyServiceAssertion(forge(runtime.privateKey, { iat: now, exp: now + 3600 }), opts)).toBe("lifetime-too-long");
  });

  it("claw-auth still signs as itself, but never accepts its own assertion: it calls its own routes in-process", () => {
    const h = serviceAuthHeaders("xyne-spaces", "post", "http://spaces.internal/api/x?y=1");
    const self = h["x-service-assertion"]!;
    expect(JSON.parse(Buffer.from(self.split(".")[1]!, "base64url").toString())).toMatchObject({ iss: "xyne-claw-auth", aud: "xyne-spaces" });
    // Its own key, as if it called itself: no allow list may name it, and its key verifies nothing.
    const toSelf = forge(claw.privateKey, { iss: "xyne-claw-auth" }, { kid: "claw-1" });
    expect(verifyServiceAssertion(toSelf, opts)).toBe("issuer-not-allowed");
    expect(verifyServiceAssertion(toSelf, { ...opts, allow: ["xyne-claw-auth"] as never })).toBe("unknown-key");
    // The MCP service only receives from claw-auth: even a forced allow list finds no key for it.
    const fromMcp = forge(claw.privateKey, { iss: "xyne-claw-mcp" }, { kid: "claw-1" });
    expect(verifyServiceAssertion(fromMcp, opts)).toBe("issuer-not-allowed");
    expect(verifyServiceAssertion(fromMcp, { ...opts, allow: ["xyne-claw-mcp"] as never })).toBe("unknown-key");
    expect(signServiceAssertion("xyne-spaces", "GET", "/x").split(".")).toHaveLength(3);
  });

  it("each assertion is accepted once; Redis down fails closed", async () => {
    const token = forge(runtime.privateKey, {});
    const req = () => ({ method: "POST", originalUrl: opts.path, headers: { "x-service-assertion": token } }) as never;
    expect(await authenticateCaller(req(), ["xyne-claw"])).toBe("xyne-claw");
    expect(await authenticateCaller(req(), ["xyne-claw"])).toBe("rejected");
    m.redisDown = true;
    const fresh = forge(runtime.privateKey, {});
    expect(await authenticateCaller({ method: "POST", originalUrl: opts.path, headers: { "x-service-assertion": fresh } } as never, ["xyne-claw"])).toBe("unavailable");
  });

  it("requireDataPlaneSave: waits for Redis, and takes only the data plane", async () => {
    const plane = generateKeyPairSync("ec", { namedCurve: "P-256" });
    (CONFIG as unknown as Record<string, unknown>)["clawDataPlanePublicKeys"] = { "plane-1": plane.publicKey.export({ type: "spki", format: "pem" }) };
    const send = (token: string) => {
      const res = { status: vi.fn(() => res), json: vi.fn() } as { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> };
      const next = vi.fn();
      return { res, next, done: requireDataPlaneSave({ method: "POST", originalUrl: opts.path, headers: { "x-service-assertion": token } } as never, res as never, next) };
    };
    vi.useFakeTimers();
    try {
      const claims = { iss: "xyne-claw-data-plane" };
      m.redisDown = true;
      const save = send(forge(plane.privateKey, claims, { kid: "plane-1" }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect([save.next.mock.calls.length, save.res.status.mock.calls.length]).toEqual([0, 0]);
      m.redisDown = false;
      await vi.advanceTimersByTimeAsync(1_000);
      await save.done;
      expect(save.next).toHaveBeenCalledOnce();

      const other = send(forge(runtime.privateKey, {}));
      await other.done;
      expect(other.res.status).toHaveBeenCalledWith(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a request is verified once even when two gates check it", async () => {
    const r = { method: "POST", originalUrl: opts.path, headers: { "x-service-assertion": forge(runtime.privateKey, {}) } } as never;
    expect(await authenticateCaller(r, ["xyne-claw"])).toBe("xyne-claw");
    expect(await authenticateCaller(r, ["xyne-claw", "xyne-spaces"])).toBe("xyne-claw");
    expect(await authenticateCaller(r, ["xyne-spaces"])).toBe("rejected");
  });

  it("binds a signed query (qh): a changed query is refused, an unsigned one is not marked signed", async () => {
    const path = "/claw/api/v1/internal/agents/installed";
    const query = "workspaceId=ws-1&spacesOrgId=sorg-1&workspaceStatus=ACTIVE&spacesOrgName=Acme";
    const spacesToken = (claims: Record<string, unknown>) => forge(spaces.privateKey, { iss: "xyne-spaces", htm: "GET", htu: path, ...claims }, { kid: "spaces-1" });
    const req = (token: string, q: string) => ({ method: "GET", originalUrl: `${path}?${q}`, headers: { "x-service-assertion": token } }) as never;
    const signed = req(spacesToken({ qh: queryHash(query) }), query);
    expect(await authenticateCaller(signed, ["xyne-spaces"])).toBe("xyne-spaces");
    expect(signedQuery(signed)).toBe(true);
    const tampered = req(spacesToken({ qh: queryHash(query) }), query.replace("sorg-1", "sorg-2"));
    expect(await authenticateCaller(tampered, ["xyne-spaces"])).toBe("rejected");
    const unsigned = req(spacesToken({}), query);
    expect(await authenticateCaller(unsigned, ["xyne-spaces"])).toBe("xyne-spaces");
    expect(signedQuery(unsigned)).toBe(false);
  });

  it("binds a signed body (bh): another body is refused, an unsigned one is not marked signed", async () => {
    const path = "/claw/api/v1/internal/brain-card";
    const body = JSON.stringify({ spacesUserId: "su-1", workspaceId: "ws-1" });
    const bh = createHash("sha256").update(body).digest("hex");
    const seen = async (claims: Record<string, unknown>, received?: string) => {
      const req = { method: "POST", originalUrl: path, ...(received === undefined ? {} : { rawBody: Buffer.from(received) }), headers: { "x-service-assertion": forge(spaces.privateKey, { iss: "xyne-spaces", htm: "POST", htu: path, ...claims }, { kid: "spaces-1" }) } } as never;
      return [await authenticateCaller(req, ["xyne-spaces"]), signedBody(req)];
    };
    expect(await seen({ bh }, body)).toEqual(["xyne-spaces", true]);
    expect(await seen({ bh }, body.replace("su-1", "su-2"))).toEqual(["rejected", false]);
    expect(await seen({ bh })).toEqual(["rejected", false]);
    expect(await seen({ bh: createHash("sha256").update("").digest("hex") })).toEqual(["xyne-spaces", true]);
    expect(await seen({}, body)).toEqual(["xyne-spaces", false]);
    expect(await seen({ bh: 7 }, body)).toEqual(["rejected", false]);
    // A refused call leaves its assertion unused: the body it signed still goes through.
    const token = forge(spaces.privateKey, { iss: "xyne-spaces", htm: "POST", htu: path, bh }, { kid: "spaces-1" });
    const once = (raw: string) => authenticateCaller({ method: "POST", originalUrl: path, rawBody: Buffer.from(raw), headers: { "x-service-assertion": token } } as never, ["xyne-spaces"]);
    expect([await once("{}"), await once(body)]).toEqual(["rejected", "xyne-spaces"]);
    const sent = serviceAuthHeaders("xyne-spaces", "POST", path, body)["x-service-assertion"]!;
    expect(JSON.parse(Buffer.from(sent.split(".")[1]!, "base64url").toString())).toMatchObject({ bh });
  });

  it("checks a signed body against the bytes the app's own parsers received", async () => {
    const path = "/claw/api/v1/signed";
    const app = express();
    installParsers(app);
    app.post(path, requireService("xyne-spaces"), (req, res) => void res.json({ signed: signedBody(req) }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((ready) => server.once("listening", ready));
      const body = '{ "name": "Zoë \u{1F600}" }';
      const bh = createHash("sha256").update(body).digest("hex");
      const send = async (sent: string) => {
        const token = forge(spaces.privateKey, { iss: "xyne-spaces", htu: path, bh }, { kid: "spaces-1" });
        const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-service-assertion": token }, body: sent });
        return [res.status, res.ok ? await res.json() : null];
      };
      expect(await send(body)).toEqual([200, { signed: true }]);
      expect(await send(body.replace("Zoë", "Zoe"))).toEqual([401, null]);
    } finally {
      server.close();
    }
  });

  it("requireService: 401 without an assertion (an old shared key is just ignored)", async () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    await requireService("xyne-claw")({ method: "POST", originalUrl: opts.path, headers: { "x-s2s-key": "anything" } } as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});
