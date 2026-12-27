import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { aesSeal, sealingKey } from "./sealed-box";
import { enc, unb64url } from "./util";

const held = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util")>()),
  keySlot: (name: string) => ({ get: async () => held.get(name), put: async (v: unknown) => void held.set(name, v), clear: async () => void held.delete(name) }),
}));

const { openClawFile } = await import("./files");
const { fileDeleteSignature, fileShareSignature } = await import("./device");

const PIECE = 1024 * 1024;
const FILE = `f_${"0a".repeat(16)}`;
const OTHER = `f_${"0b".repeat(16)}`;
type Asked = { id: string; app?: string; design?: string; key: { id: string; publicKey: string }; deviceSignature: string };
const claimsOf = (jws: string) => JSON.parse(Buffer.from(jws.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
const ask = { baseUrl: "/claw/api/v1", id: FILE };

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  held.set("xyne-claw-device", { id: "dev1", privateKey: pair.privateKey, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** The data plane's answer for `asked`: `pieces` in a container for file `id`, sent as `change` leaves its parts. */
async function answer(asked: Asked, pieces: Uint8Array[], o: { id?: string; size?: number; change?: (parts: Uint8Array[]) => Uint8Array[] } = {}): Promise<Response> {
  const id = o.id ?? FILE;
  const { epk, key } = await sealingKey(unb64url(asked.key.publicKey), "claw-file-open/v1");
  const header = Buffer.concat([Buffer.from("XEF1"), Buffer.from([4]), Buffer.from("bk-1"), Buffer.from([0, 0x10, 0, 0]), Buffer.from(id.slice(2), "hex")]);
  const parts: Uint8Array[] = [header];
  for (const [i, piece] of pieces.entries()) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const additionalData = Buffer.concat([header, Buffer.from([0, 0, 0, i, i === pieces.length - 1 ? 1 : 0])]);
    parts.push(Buffer.concat([iv, Buffer.from(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, new Uint8Array(piece)))]));
  }
  const size = o.size ?? pieces.reduce((n, p) => n + p.length, 0);
  const about = await aesSeal(key, `claw-file-open/v1|${id}`, enc.encode(JSON.stringify({ name: "plan.pdf", mimeType: "application/pdf", size })));
  const reply = { keyId: asked.key.id, epk: Buffer.from(epk).toString("base64url"), about: Buffer.from(about).toString("base64url") };
  const sent = Buffer.concat(o.change ? o.change(parts) : parts);
  // In parts that match no piece.
  const body = new ReadableStream({
    start(c) {
      for (let i = 0; i < sent.length; i += 700_001) c.enqueue(new Uint8Array(sent.subarray(i, i + 700_001)));
      c.close();
    },
  });
  return new Response(body, { headers: { "x-claw-file": Buffer.from(JSON.stringify(reply)).toString("base64url") } });
}

function clawAuth(reply: (asked: Asked, n: number) => Promise<Response> | Response) {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    expect(url).toBe("/claw/api/v1/files/open");
    asked.push(JSON.parse(init.body) as Asked);
    return reply(asked.at(-1)!, asked.length);
  });
  return asked;
}
const refusal = (status: number, error: string) => new Response(JSON.stringify({ success: false, error }), { status });
const whole = (n: number, by: number) => new Uint8Array(n).fill(by);

describe("openClawFile", () => {
  it("opens a file of several pieces with a signature for this file and key", async () => {
    const asked = clawAuth((a) => answer(a, [whole(PIECE, 1), whole(PIECE, 2), whole(5, 3)]));
    const file = await openClawFile({ ...ask, app: "app-1" });
    expect(file).toMatchObject({ name: "plan.pdf", mimeType: "application/pdf" });
    const bytes = Buffer.from(await file.blob.arrayBuffer());
    expect(bytes.equals(Buffer.concat([whole(PIECE, 1), whole(PIECE, 2), whole(5, 3)]))).toBe(true);
    expect(asked[0]).toMatchObject({ id: FILE, app: "app-1" });
    expect(claimsOf(asked[0]!.deviceSignature)).toMatchObject({ op: "file-open", file: FILE, transitKey: `${asked[0]!.key.id}.${asked[0]!.key.publicKey}` });
  });

  it("opens an empty file", async () => {
    clawAuth((a) => answer(a, [whole(0, 0)]));
    expect((await openClawFile(ask)).blob.size).toBe(0);
  });

  it.each([
    ["cut short", { change: (p: Uint8Array[]) => p.slice(0, 2) }],
    ["reordered", { change: (p: Uint8Array[]) => [p[0]!, p[2]!, p[1]!, p[3]!] }],
    ["with another header", { change: (p: Uint8Array[]) => [Buffer.from(p[0]!).fill(9, 0, 4), ...p.slice(1)] }],
    ["with more after it", { change: (p: Uint8Array[]) => [...p, whole(1, 0)] }],
    ["of another size", { size: PIECE }],
    ["of another file", { id: OTHER }],
  ])("gives nothing for an answer %s", async (_what, change) => {
    clawAuth((a) => answer(a, [whole(PIECE, 1), whole(PIECE, 2), whole(5, 3)], change));
    await expect(openClawFile(ask)).rejects.toThrow("The file could not be opened");
  });

  it("asks again with a new signature while the data plane is busy, and says why it was refused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const asked = clawAuth((a, n) => (n === 1 ? refusal(429, "owner-files-busy") : answer(a, [whole(3, 1)])));
    const file = openClawFile(ask);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await vi.runAllTimersAsync();
    expect((await file).blob.size).toBe(3);
    expect(claimsOf(asked[0]!.deviceSignature)["nonce"]).not.toBe(claimsOf(asked[1]!.deviceSignature)["nonce"]);
    clawAuth(() => refusal(404, "file-unavailable"));
    await expect(openClawFile(ask)).rejects.toMatchObject({ status: 404, reason: "file-unavailable" });
  });

  it("opens three files at a time, a failed one making room too", async () => {
    let now = 0;
    let most = 0;
    clawAuth(async (a, n) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now -= 1;
      return n === 2 ? refusal(404, "file-unavailable") : answer(a, [whole(1, 1)]);
    });
    const all = await Promise.allSettled(Array.from({ length: 8 }, () => openClawFile(ask)));
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(7);
    expect(most).toBe(3);
  });
});

it("the signatures to share and to delete name only what they are for", async () => {
  const signed = async (s: Promise<string>) => {
    const { v, exp, nonce, ...claims } = claimsOf(await s);
    expect([v, typeof exp, typeof nonce]).toEqual([1, "number", "string"]);
    return claims;
  };
  expect(await signed(fileShareSignature({ org: "org-1", file: FILE, workspace: "ws-1" }))).toEqual({ op: "file-share", org: "org-1", file: FILE, workspace: "ws-1" });
  expect(await signed(fileShareSignature({ org: "org-1", file: FILE, until: 5 }))).toEqual({ op: "file-share", org: "org-1", file: FILE, until: 5 });
  expect(await signed(fileDeleteSignature({ conversation: "c1" }))).toEqual({ op: "file-delete", conversation: "c1" });
});
