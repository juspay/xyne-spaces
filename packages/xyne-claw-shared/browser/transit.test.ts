import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { aesSeal, sealingKey } from "./sealed-box";
import { enc, unb64url } from "./util";

// IndexedDB slots (the device key, the transit key) held in memory, one per name.
const held = vi.hoisted(() => new Map<string, unknown>());
vi.mock("./util", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./util")>()),
  keySlot: (name: string) => ({ get: async () => held.get(name), put: async (v: unknown) => void held.set(name, v), clear: async () => void held.delete(name) }),
}));

const { openTexts, openTextMarkers, openRows, TransitReader } = await import("./transit");
const { forgetClawOrg, sha256Hex } = await import("./device");

const A = `t_${"a".repeat(24)}`;
const B = `t_${"b".repeat(24)}`;
type Asked = { texts: string[]; key: { id: string; publicKey: string }; deviceSignature: string };

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  held.set("xyne-claw-device", { id: "dev1", privateKey: pair.privateKey, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  org.now = "org-1";
  forgetClawOrg();
});

/** The org the session acts in, as the fake claw-auth's /users/me says it. */
const org = { now: "org-1" };
const claimsOf = (jws: string) => JSON.parse(Buffer.from(jws.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;

/** A fake claw-auth /texts/open: each item sealed to the browser key under `aadOf(itemKey)`. */
function plane(items: Record<string, string>, active: Record<string, number>, aadOf = (k: string) => k) {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (url === "/claw/api/v1/users/me") return new Response(JSON.stringify({ success: true, data: { orgId: org.now } }), { status: 200 });
    expect(url).toBe("/claw/api/v1/texts/open");
    const body = JSON.parse(init.body) as Asked;
    asked.push(body);
    if (claimsOf(body.deviceSignature)["org"] !== org.now) return new Response(JSON.stringify({ success: false, error: "signature-wrong-org" }), { status: 403 });
    const { epk, key } = await sealingKey(unb64url(body.key.publicKey), "claw-open/v1");
    const sealed: Record<string, string> = {};
    for (const [k, text] of Object.entries(items)) sealed[k] = Buffer.from(await aesSeal(key, `claw-open/v1|${aadOf(k)}`, enc.encode(text))).toString("base64url");
    const data = { keyId: body.key.id, epk: Buffer.from(epk).toString("base64url"), items: sealed, active, refused: [] };
    return new Response(JSON.stringify({ success: true, data }), { status: 200 });
  });
  return asked;
}

describe("openTexts", () => {
  it("opens active and pinned versions, once per id, with a text-open signature over the ids", async () => {
    const asked = plane({ [`${A}@5`]: "prompt v5", [`${A}@3`]: "prompt v3" }, { [A]: 5 });
    const texts = await openTexts("/claw/api/v1", {}, [A, `${A}@3`, A]);
    expect(texts.get(A)).toBe("prompt v5");
    expect(texts.get(`${A}@3`)).toBe("prompt v3");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.texts).toEqual([A, `${A}@3`]);
    const claims = JSON.parse(Buffer.from(asked[0]!.deviceSignature.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
    expect(claims).toMatchObject({ op: "text-open", texts: await sha256Hex(`${A}\n${A}@3`) });
    expect(String(claims["transitKey"])).toMatch(new RegExp(`^${asked[0]!.key.id}\\.`));
  });

  it("names the session's org, and asks for it again when it changed", async () => {
    const asked = plane({ [`${A}@1`]: "body" }, { [A]: 1 });
    await openTexts("/claw/api/v1", {}, [A]);
    org.now = "org-2";
    expect((await openTexts("/claw/api/v1", {}, [A])).get(A)).toBe("body");
    expect(asked.map((a) => claimsOf(a.deviceSignature)["org"])).toEqual(["org-1", "org-1", "org-2"]);
  });

  it("refuses a box relabelled as another text's (claw-auth swapping items)", async () => {
    plane({ [`${A}@5`]: "B's text" }, { [A]: 5 }, () => `${B}@1`);
    await expect(openTexts("/claw/api/v1", {}, [A])).rejects.toThrow();
  });

  it("leaves refused markers in place and asks nothing when there are none", async () => {
    plane({ [`${A}@1`]: "body" }, { [A]: 1 });
    const value = [{ note: `⟦text:${A}⟧` }, { note: `⟦text:${B}⟧` }];
    expect(await openTextMarkers("/claw/api/v1", {}, value, "skillRequest")).toEqual([{ note: "body" }, { note: `⟦text:${B}⟧` }]);
    expect(value[0]!.note).toBe(`⟦text:${A}⟧`);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const none of [{ note: "plain" }, { status: `⟦text:${A}⟧` }]) expect(await openTextMarkers("/claw/api/v1", {}, none, "skillRequest")).toEqual(none);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

const R1 = `r_${"1".repeat(24)}`;
const R2 = `r_${"2".repeat(24)}`;

/** A fake claw-auth /chat/:conv/open: the refs asked for that `refs` holds, sealed to the browser key. */
function refPlane(refs: Record<string, string>) {
  const asked: Array<{ url: string; refs: string[] }> = [];
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { refs: string[]; key: { publicKey: string } };
    asked.push({ url, refs: body.refs });
    const { epk, key } = await sealingKey(unb64url(body.key.publicKey), "claw-open/v1");
    const items: Record<string, string> = {};
    for (const id of body.refs) if (refs[id] !== undefined) items[id] = Buffer.from(await aesSeal(key, `claw-open/v1|${id}`, enc.encode(refs[id]))).toString("base64url");
    return new Response(JSON.stringify({ success: true, data: { epk: Buffer.from(epk).toString("base64url"), items } }), { status: 200 });
  });
  return asked;
}

describe("openMarkers", () => {
  it("fills a sealedJson with its parsed JSON, opens the markers inside it, and passes plain text through", async () => {
    const asked = refPlane({ [R1]: JSON.stringify([{ title: `⟦ref:${R2}⟧` }]), [R2]: "Doc" });
    const card = { args: "plain", citations: { sealedJson: `⟦ref:${R1}⟧` } };
    const opened = await new TransitReader("/claw/api/v1/agent-chat/a/chat", {}).openMarkers("c1", card);
    expect(opened).toEqual({ args: "plain", citations: [{ title: "Doc" }] });
    expect(asked.map((a) => a.refs)).toEqual([[R1], [R2]]);
  });

  it("opens a stored answer that is JSON into valid JSON", async () => {
    const text = 'a "quoted"\nline \\ end';
    refPlane({ [R1]: text });
    const stored = { content: JSON.stringify({ items: [{ title: `⟦ref:${R1}⟧` }] }, null, 2) };
    const opened = await new TransitReader("/claw/api/v1/agent-chat/a/chat", {}).openMarkers("c1", stored);
    expect(JSON.parse(opened.content)).toEqual({ items: [{ title: text }] });
  });

  it("openRows asks once per agent and conversation (a row's open scope first), and leaves rows without one as they came", async () => {
    const asked = refPlane({ [R1]: "task one", [R2]: "task two" });
    const rows = [
      { agentSlug: "a", conversationId: "c1", task: `⟦ref:${R1}⟧` },
      { agentSlug: "a", conversationId: null, task: `⟦ref:${R2}⟧` },
      { agentSlug: "child", conversationId: null, open: { agentSlug: "a", conversationId: "c1" }, task: `⟦ref:${R2}⟧` },
    ];
    expect((await openRows("/claw/api/v1", rows)).map((r) => r.task)).toEqual(["task one", `⟦ref:${R2}⟧`, "task two"]);
    expect(asked).toEqual([{ url: "/claw/api/v1/agent-chat/a/chat/c1/open", refs: [R1, R2] }]);
  });
});
