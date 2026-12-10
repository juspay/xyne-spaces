import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { argsHash, canonicalJson, currentDevice, deviceClient, forgetDevice, runSignature, sha256Hex } from "./device";
import { unb64url } from "./util";

// The same vectors as the data plane's and claw-auth's tests: the browser signs argsHash, the
// data plane hashes the argsJson bytes claw-auth sends, so they must agree byte for byte.
describe("argsHash", () => {
  it("hashes the canonical JSON (sorted keys, arrays in order, no whitespace)", async () => {
    const params = { b: 1, a: [2, { d: 3, c: 4 }] };
    const canonical = '{"a":[2,{"c":4,"d":3}],"b":1}';
    expect(canonicalJson(params)).toBe(canonical);
    expect(await argsHash(params)).toBe(await sha256Hex(canonical));
  });

  it("is the same for the same arguments in any key order", async () => {
    expect(await argsHash({ x: "1", y: { q: true, p: null } })).toBe(await argsHash({ y: { p: null, q: true }, x: "1" }));
  });

  it("hashes missing arguments as an empty object", async () => {
    expect(await argsHash(undefined)).toBe(await sha256Hex("{}"));
  });

  it("matches a known SHA-256", async () => {
    expect(await sha256Hex("{}")).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  });
});

// ── Desktop link (the desktop app approved from the browser) ─────────────────────────────────

/** A minimal IndexedDB: one "keys" store per database name, values kept as given. */
function fakeIndexedDb() {
  const dbs = new Map<string, Map<string, unknown>>();
  const request = <T>(run: () => T) => {
    const req: { result?: T; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void } = {};
    queueMicrotask(() => {
      req.result = run();
      req.onsuccess?.();
    });
    return req;
  };
  return {
    open: (name: string) =>
      request(() => {
        const data = dbs.get(name) ?? new Map<string, unknown>();
        dbs.set(name, data);
        const store = {
          get: (k: string) => request(() => data.get(k)),
          put: (v: unknown, k: string) => request(() => data.set(k, v)),
          delete: (k: string) => request(() => data.delete(k)),
        };
        return { transaction: () => ({ objectStore: () => store }) };
      }),
  };
}

type Call = { op: string; body: Record<string, unknown> };

/** claw-auth at /devices: records each call and answers with `reply(op, body)`. */
function fakeClawAuth(reply: (op: string, body: Record<string, unknown>) => { status?: number; data?: unknown; error?: string }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    const op = url.split("/").pop()!;
    const body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ op, body });
    const r = reply(op, body);
    const status = r.status ?? 200;
    return new Response(JSON.stringify(status < 300 ? { success: true, data: r.data } : { success: false, error: r.error }), { status });
  });
  return calls;
}

/** Verify a self-signature (`<payload>.<sig>`) with the raw public key, and return its payload. */
async function selfSigned(signature: string, devicePublicKey: string): Promise<Record<string, unknown>> {
  const [payload, sig] = signature.split(".") as [string, string];
  const key = await crypto.subtle.importKey("raw", unb64url(devicePublicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, unb64url(sig), unb64url(payload))).toBe(true);
  return JSON.parse(new TextDecoder().decode(unb64url(payload))) as Record<string, unknown>;
}

const noVouch = async (): Promise<string> => {
  throw new Error("no vouch in these tests");
};

describe("desktop link", () => {
  beforeEach(async () => {
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    await forgetDevice();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("requests a link with a fresh key and a self-signature for the user", async () => {
    const calls = fakeClawAuth(() => ({ data: { requestId: "r1", code: "ABCDEFGH", expiresAt: 2_000_000_000 } }));
    const out = await deviceClient("/devices", noVouch).linkRequest("claw-user-1", { label: "Xyne desktop · macOS", platform: "macOS" });
    expect(out).toEqual({ requestId: "r1", code: "ABCDEFGH", expiresAt: 2_000_000_000 });
    const [call] = calls;
    expect(call?.op).toBe("link-request");
    expect(call?.body).toMatchObject({ label: "Xyne desktop · macOS", platform: "macOS" });
    const payload = await selfSigned(String(call?.body["selfSignature"]), String(call?.body["devicePublicKey"]));
    expect(payload).toMatchObject({ v: 1, op: "link-request", user: "claw-user-1" });
    const now = Math.floor(Date.now() / 1000);
    expect(payload["exp"]).toBeGreaterThan(now);
    expect(payload["exp"]).toBeLessThanOrEqual(now + 300);
    expect(typeof payload["nonce"]).toBe("string");
  });

  it("redeems with the same key: pending, then approved and kept as this app's device", async () => {
    let approved = false;
    const calls = fakeClawAuth((op) =>
      op === "link-request" ? { data: { requestId: "r1", code: "ABCDEFGH", expiresAt: 2_000_000_000 } }
      : approved ? { data: { status: "approved", deviceId: "dev-1", expiresAt: 2_000_000_000 } }
      : { data: { status: "pending" } },
    );
    const devices = deviceClient("/devices", noVouch);
    await devices.linkRequest("claw-user-1", { label: "Xyne desktop · macOS", platform: "macOS" });
    const devicePublicKey = String(calls[0]?.body["devicePublicKey"]);

    expect(await devices.linkRedeem("r1")).toBe("pending");
    expect(await currentDevice()).toBeUndefined();
    approved = true;
    expect(await devices.linkRedeem("r1")).toBe("approved");
    expect(await currentDevice()).toEqual({ id: "dev-1", expiresAt: 2_000_000_000 });

    const redeem = calls.filter((c) => c.op === "link-redeem").at(-1);
    expect(redeem?.body["requestId"]).toBe("r1");
    expect(await selfSigned(String(redeem?.body["selfSignature"]), devicePublicKey)).toMatchObject({
      v: 1, op: "link-redeem", user: "claw-user-1", request: "r1",
    });
    // The approved key now signs runs.
    expect((await runSignature("conv-1")).startsWith("dev-1.")).toBe(true);
    // Redeemed once: the pending request is gone.
    await expect(devices.linkRedeem("r1")).rejects.toMatchObject({ reason: "link-not-requested" });
  });

  it("forgets an expired request", async () => {
    fakeClawAuth((op) =>
      op === "link-request" ? { data: { requestId: "r1", code: "ABCDEFGH", expiresAt: 2_000_000_000 } } : { status: 410, error: "link-expired" },
    );
    const devices = deviceClient("/devices", noVouch);
    await devices.linkRequest("claw-user-1", { label: "Xyne desktop · macOS", platform: "macOS" });
    await expect(devices.linkRedeem("r1")).rejects.toMatchObject({ status: 410, reason: "link-expired" });
    await expect(devices.linkRedeem("r1")).rejects.toMatchObject({ reason: "link-not-requested" });
  });

  it("never redeems a request this app didn't make", async () => {
    const calls = fakeClawAuth(() => ({ data: { status: "pending" } }));
    await expect(deviceClient("/devices", noVouch).linkRedeem("someone-elses")).rejects.toMatchObject({ reason: "link-not-requested" });
    expect(calls).toHaveLength(0);
  });

  it("in the desktop app, ensure asks for a link instead of a passkey", async () => {
    const get = vi.fn();
    vi.stubGlobal("navigator", { userAgent: "Electron/30", credentials: { get, create: get } });
    const calls = fakeClawAuth(() => ({ data: {} }));
    await expect(deviceClient("/devices", noVouch).ensure({ name: "a@b.c" }, { isDesktopApp: true })).rejects.toMatchObject({
      status: 409,
      reason: "device-link-required",
    });
    expect(get).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("approves a link with the typed code and the passkey, naming no key of its own", async () => {
    const assertion = {
      id: "cred-1",
      response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([2]).buffer, signature: new Uint8Array([3]).buffer },
    };
    const get = vi.fn(async () => assertion);
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", { userAgent: "Chrome/130", credentials: { get } });
    vi.stubGlobal("location", { hostname: "spaces.example" });
    const calls = fakeClawAuth((op) =>
      op === "challenge" ? { data: { challenge: "AAAA", credentialIds: ["AQ"] } } : { data: { deviceId: "dev-9", expiresAt: 2_000_000_000 } },
    );
    await deviceClient("/devices", noVouch).approveLink("r1", "abcd-efgh");
    expect(calls.map((c) => c.op)).toEqual(["challenge", "approve"]);
    expect(calls[0]?.body).toEqual({ purpose: "approve-link", requestId: "r1", code: "abcd-efgh" });
    expect(calls[1]?.body).toMatchObject({ challenge: "AAAA", assertion: { id: "cred-1" } });
    // The approving browser keeps nothing: the device is the desktop's.
    expect(await currentDevice()).toBeUndefined();
  });

  it("says so when the code is wrong", async () => {
    vi.stubGlobal("PublicKeyCredential", class {});
    vi.stubGlobal("navigator", { userAgent: "Chrome/130", credentials: { get: vi.fn() } });
    fakeClawAuth(() => ({ status: 409, error: "link-code-wrong" }));
    await expect(deviceClient("/devices", noVouch).approveLink("r1", "WRONG")).rejects.toMatchObject({ status: 409, reason: "link-code-wrong" });
  });
});
