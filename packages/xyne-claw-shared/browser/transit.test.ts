import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The transit key and the device's key live in IndexedDB in a browser; here each is an in-memory slot.
const held = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util")>()),
  keySlot: (name: string) => ({
    get: async () => held.get(name),
    put: async (value: unknown) => {
      held.set(name, value);
    },
    clear: async () => {
      held.delete(name);
    },
  }),
}));

const { privateRefOf, TransitReader } = await import("./transit");
const { sha256Hex } = await import("./device");
const { aesSeal, sealingKey } = await import("./sealed-box");
const { b64url, enc, unb64url } = await import("./util");

const refId = (n: number, first = "0") => `r_${first}${n.toString(16).padStart(23, "0")}`;
const marker = (id: string) => `⟦ref:${id}⟧`;

type OpenRequest = { url: string; headers: Record<string, string>; refs: string[]; key: { id: string; publicKey: string }; deviceSignature: string };
let requests: OpenRequest[] = [];
/** The text kept at each reference, as the data plane has it. */
let stored = new Map<string, string>();

/** The claims of a device signature. */
const claims = (signature: string) => JSON.parse(Buffer.from(signature.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  held.set("xyne-claw-device", { id: "dev1", privateKey: pair.privateKey, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
});

beforeEach(() => {
  requests = [];
  stored = new Map();
  // claw-auth's /open, answering as the data plane does: each found reference sealed to the browser's key.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { headers: Record<string, string>; body: string }) => {
      const body = JSON.parse(init.body) as Omit<OpenRequest, "url" | "headers">;
      requests.push({ url, headers: init.headers, ...body });
      const { epk, key } = await sealingKey(unb64url(body.key.publicKey), "claw-open/v1");
      const items: Record<string, string> = {};
      for (const id of body.refs) {
        const text = stored.get(id);
        if (text !== undefined) items[id] = b64url(await aesSeal(key, `claw-open/v1|${id}`, enc.encode(text)));
      }
      return new Response(JSON.stringify({ data: { epk: b64url(epk), items } }), { status: 200 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("privateRefOf", () => {
  it("gives the id of a string that is one private reference's marker", () => {
    for (const first of "89abcdef") expect(privateRefOf(marker(refId(1, first)))).toBe(refId(1, first));
  });

  it("gives none for another reference, more than the marker, or other text", () => {
    for (const first of "01234567") expect(privateRefOf(marker(refId(1, first)))).toBeUndefined();
    const id = refId(1, "8");
    expect(privateRefOf(` ${marker(id)}`)).toBeUndefined();
    expect(privateRefOf(`${marker(id)}\n`)).toBeUndefined();
    expect(privateRefOf(`${marker(id)}${marker(id)}`)).toBeUndefined();
    expect(privateRefOf(`Title ${marker(id)}`)).toBeUndefined();
    expect(privateRefOf(id)).toBeUndefined();
    expect(privateRefOf(marker("r_8ABCDEF00000000000000000"))).toBeUndefined();
    expect(privateRefOf(marker(id.slice(0, -1)))).toBeUndefined();
    expect(privateRefOf("New chat")).toBeUndefined();
    expect(privateRefOf("")).toBeUndefined();
  });
});

describe("TransitReader.openRefs", () => {
  const reader = () => new TransitReader("https://claw.example/api/v1/agent-chat/helper/chat", { "x-user-id": "user-1" });

  it("opens references by id, leaving out one that isn't found", async () => {
    const [a, b, missing] = [refId(1), refId(2, "9"), refId(3)];
    stored.set(a, "first ✓").set(b, "a title");
    const texts = await reader().openRefs("conv-1", [a, b, missing, a]);
    expect([...texts]).toEqual([
      [a, "first ✓"],
      [b, "a title"],
    ]);
    expect(requests).toHaveLength(1);
    const sent = requests[0]!;
    expect(sent.url).toBe("https://claw.example/api/v1/agent-chat/helper/chat/conv-1/open");
    expect(sent.headers).toMatchObject({ "x-user-id": "user-1" });
    expect(sent.refs).toEqual([a, b, missing]);
    // Signed for this conversation, this browser's transit key and exactly these ids.
    expect(claims(sent.deviceSignature)).toMatchObject({ op: "open", conversation: "conv-1", transitKey: `${sent.key.id}.${sent.key.publicKey}`, refs: await sha256Hex([a, b, missing].join("\n")) });
  });

  it("asks for 500 ids a request, each request with its own signature", async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => refId(i));
    for (const id of ids) stored.set(id, `text of ${id}`);
    const texts = await reader().openRefs("conv-1", ids);
    expect(texts.size).toBe(1001);
    expect(texts.get(ids[1000]!)).toBe(`text of ${ids[1000]!}`);
    expect(requests.map((r) => r.refs.length)).toEqual([500, 500, 1]);
    expect(new Set(requests.map((r) => r.deviceSignature)).size).toBe(3);
    expect(new Set(requests.map((r) => claims(r.deviceSignature)["nonce"])).size).toBe(3);
    for (const r of requests) expect(claims(r.deviceSignature)).toMatchObject({ conversation: "conv-1", refs: await sha256Hex(r.refs.join("\n")) });
  });

  it("asks for nothing when given no ids", async () => {
    expect((await reader().openRefs("conv-1", [])).size).toBe(0);
    expect(requests).toHaveLength(0);
  });

  it("rejects when the request is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "device-not-approved" }), { status: 403 })));
    await expect(reader().openRefs("conv-1", [refId(1)])).rejects.toMatchObject({ status: 403, reason: "device-not-approved" });
  });
});

describe("TransitReader.openMarkers", () => {
  const reader = () => new TransitReader("https://claw.example/api/v1/agent-chat/helper/chat", {});

  it("fills the markers found anywhere in a value, and keeps one that can't be opened", async () => {
    const [a, b, missing] = [refId(1), refId(2, "c"), refId(3)];
    stored.set(a, "the answer").set(b, "a card");
    const value = { content: `Said: ${marker(a)} and ${marker(a)}`, cards: [{ result: marker(b), n: 1 }, marker(missing)], plain: "no marker" };
    expect(await reader().openMarkers("conv-1", value)).toEqual({ content: "Said: the answer and the answer", cards: [{ result: "a card", n: 1 }, marker(missing)], plain: "no marker" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.refs).toEqual([a, b, missing]);
  });

  it("returns a value without markers as it is, asking for nothing", async () => {
    const value = { content: "plain" };
    expect(await reader().openMarkers("conv-1", value)).toBe(value);
    expect(requests).toHaveLength(0);
  });
});
