import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aesSeal, sealingKey } from "./sealed-box";

/** The Digital Twin's rows, opened for their owner's browser. */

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
const signed = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("./device", () => ({ openSignature: async (...args: unknown[]) => (signed.calls.push(args), `sig-${String(args[0])}`) }));

const { b64url, enc, unb64url } = await import("./util");
const { openTwinTexts } = await import("./transit");

type Sent = { refs: string[]; key: { id: string; publicKey: string }; deviceSignature: string };
const sent: Array<{ url: string; body: Sent }> = [];
const texts = new Map<string, string>();
let refuse = false;
const ref = (n: number) => `r_${n.toString(16).padStart(24, "0")}`;
const marker = (n: number) => `⟦ref:${ref(n)}⟧`;

async function answer(url: string, init: { body: string }): Promise<Response> {
  const body = JSON.parse(init.body) as Sent;
  sent.push({ url, body });
  if (refuse) return new Response(JSON.stringify({ success: false, error: "no" }), { status: 403 });
  const { epk, key } = await sealingKey(unb64url(body.key.publicKey), "claw-open/v1");
  const items: Record<string, string> = {};
  for (const id of body.refs) {
    const text = texts.get(id);
    if (text !== undefined) items[id] = b64url(await aesSeal(key, `claw-open/v1|${id}`, enc.encode(text) as never));
  }
  return new Response(JSON.stringify({ success: true, data: { epk: b64url(epk), items } }), { status: 200 });
}

beforeAll(() => vi.stubGlobal("fetch", vi.fn(answer)));
beforeEach(() => {
  sent.length = 0;
  refuse = false;
  signed.calls.length = 0;
});

describe("openTwinTexts", () => {
  it("opens proposed memories and an event's sealed parts, signed for the twin's conversation id", async () => {
    texts.set(ref(1), "Likes tea").set(ref(2), JSON.stringify({ kind: "gate", respond: true, incoming: "lunch?" }));
    const value = { candidates: [{ id: "c1", text: marker(1), editedText: null }], trace: { kind: "gate", respond: true, sealedJson: marker(2) } };
    expect(await openTwinTexts("/api/v1", value)).toEqual({
      candidates: [{ id: "c1", text: "Likes tea", editedText: null }],
      trace: { kind: "gate", respond: true, incoming: "lunch?" },
    });
    expect(sent.map((s) => s.url)).toEqual(["/api/v1/digital-twin/twin-memory/open"]);
    expect(signed.calls[0]![0]).toBe("twin-memory");
    expect(sent[0]!.body.deviceSignature).toBe("sig-twin-memory");
  });

  it("gives rows back as they came when this browser may not open them", async () => {
    refuse = true;
    const value = { text: marker(3) };
    expect(await openTwinTexts("/api/v1", value)).toEqual(value);
  });
});
