import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aesOpen, aesSeal, openingKey, sealingKey } from "./sealed-box";

/** One small model task from the browser: sealed to the data plane, signed here, its answer opened here. */

// Keys live in IndexedDB in a browser; here, in memory by slot.
const slots = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util")>()),
  keySlot: (name: string) => ({
    get: async () => slots.get(name),
    put: async (value: unknown) => void slots.set(name, value),
    clear: async () => void slots.delete(name),
  }),
}));

const { b64url, enc, unb64url } = await import("./util");
const { askClaw } = await import("./transit");

type Sent = { task: string; input: { keyId: string; epk: string; sealed: string }; key: { id: string; publicKey: string }; deviceSignature: string };
const EC = { name: "ECDH", namedCurve: "P-256" } as const;
let plane: CryptoKeyPair;
let point: Uint8Array<ArrayBuffer>;
let device: CryptoKeyPair;
const sent: Array<{ path: string; body: Sent | undefined }> = [];
let hashOf = async (body: Sent) => hex(await crypto.subtle.digest("SHA-256", unb64url(body.input.sealed)));

const dec = new TextDecoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const signedClaims = (sig: string) => JSON.parse(dec.decode(unb64url(sig.split(".")[1]!))) as Record<string, unknown>;

/** The data plane's half behind claw-auth's routes: it opens the input with its own key and seals the answer to the browser's. */
async function api(path: string, raw?: Record<string, unknown>): Promise<unknown> {
  const body = raw as Sent | undefined;
  sent.push({ path, body });
  if (path === "/ask/intake") return { keyId: "ck_1", publicKey: b64url(point), org: "org-1", user: "user-1" };
  const key = await openingKey(plane.privateKey, point, unb64url(body!.input.epk), "claw-ask/v1");
  const aad = JSON.stringify(["claw-ask/v1", "ck_1", body!.task, "org-1", "user-1"]);
  const asked = JSON.parse(dec.decode(await aesOpen(key, aad, unb64url(body!.input.sealed)))) as unknown;
  const id = `ask/${await hashOf(body!)}`;
  const to = await sealingKey(unb64url(body!.key.publicKey), "claw-open/v1");
  return { keyId: body!.key.id, epk: b64url(to.epk), items: { [id]: b64url(await aesSeal(to.key, `claw-open/v1|${id}`, enc.encode(JSON.stringify({ asked })))) } };
}

const ask = (over: Partial<Parameters<typeof askClaw>[0]> = {}) => askClaw({ task: "write-prompt", input: { intent: "a triage agent" }, api, signed: (sign) => sign(), ...over });

beforeAll(async () => {
  plane = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  point = new Uint8Array(await crypto.subtle.exportKey("raw", plane.publicKey));
  device = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
});
beforeEach(() => {
  sent.length = 0;
  slots.set("xyne-claw-device", { id: "dev_1", privateKey: device.privateKey, expiresAt: Date.now() / 1000 + 3600 });
});

describe("askClaw", () => {
  it("sends the fields sealed and gives back the opened answer", async () => {
    expect(await ask()).toEqual({ asked: { intent: "a triage agent" } });
    expect(sent.map((s) => s.path)).toEqual(["/ask/intake", "/ask"]);
    expect(Object.keys(sent[1]!.body!).sort()).toEqual(["deviceSignature", "input", "key", "task"]);
    expect(JSON.stringify(sent)).not.toContain("triage");
  });

  it("signs the task, the org, the sealed input, the key it was sealed to and the key the answer goes to", async () => {
    await ask({ task: "check" });
    const body = sent[1]!.body!;
    const claims = signedClaims(body.deviceSignature);
    expect(claims).toMatchObject({ v: 1, op: "ask", task: "check", org: "org-1", input: await hashOf(body), intakeKey: b64url(point), transitKey: `${body.key.id}.${body.key.publicKey}` });
    const [, payload, sig] = body.deviceSignature.split(".");
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, device.publicKey, unb64url(sig!), unb64url(payload!))).toBe(true);
  });

  it("doesn't take the answer to another ask", async () => {
    const own = hashOf;
    hashOf = async () => "0".repeat(64);
    await expect(ask()).rejects.toThrow("The answer is not for this request.");
    hashOf = own;
  });

  it("sends nothing from a browser that isn't approved", async () => {
    slots.delete("xyne-claw-device");
    await expect(ask()).rejects.toMatchObject({ reason: "device-not-approved" });
    expect(sent.map((s) => s.path)).toEqual(["/ask/intake"]);
  });
});
