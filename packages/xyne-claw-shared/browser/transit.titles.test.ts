import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aesSeal, sealingKey } from "./sealed-box";

/** A chat list's sealed titles: opened in one request, kept until the page is reloaded. */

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
const { chatTitleText, openChatTitles } = await import("./transit");

type Sent = { key: { id: string; publicKey: string }; chats: Array<{ agentSlug: string; conversationId: string; ref: string; deviceSignature: string }> };
const sent: Array<{ url: string; body: Sent }> = [];
const texts = new Map<string, string>();
const ref = (n: number) => `r_${n.toString(16).padStart(24, "0")}`;
const chat = (n: number) => ({ conversationId: `chat-${n}`, title: `⟦ref:${ref(n)}⟧`, agentSlugs: ["home", "later"] });

/** claw-auth's route: each chat's text sealed to the browser's key, `{}` for one it can't open. */
async function answer(url: string, init: { body: string }): Promise<Response> {
  const body = JSON.parse(init.body) as Sent;
  sent.push({ url, body });
  const chats = await Promise.all(
    body.chats.map(async (c) => {
      const text = texts.get(c.ref);
      if (text === undefined) return {};
      const { epk, key } = await sealingKey(unb64url(body.key.publicKey), "claw-open/v1");
      return { epk: b64url(epk), items: { [c.ref]: b64url(await aesSeal(key, `claw-open/v1|${c.ref}`, enc.encode(text) as never)) } };
    }),
  );
  return new Response(JSON.stringify({ success: true, data: { chats } }), { status: 200 });
}

beforeAll(() => vi.stubGlobal("fetch", vi.fn(answer)));
beforeEach(() => {
  sent.length = 0;
  signed.calls.length = 0;
});

describe("openChatTitles", () => {
  it("opens the sealed ones in one request, each signed for its chat and home agent", async () => {
    texts.set(ref(1), "Launch plan").set(ref(2), ` ${"x".repeat(200)}`);
    const list = [chat(1), chat(2), chat(3), { ...chat(4), title: "Renamed" }];
    expect(chatTitleText(list[0]!.title)).toBe("");
    // Two views of the list at once ask only once.
    expect(await Promise.all([openChatTitles("/claw", list), openChatTitles("/claw", list)])).toEqual([true, false]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("/claw/conversations/open");
    expect(sent[0]!.body.chats).toEqual([1, 2, 3].map((n) => ({ agentSlug: "home", conversationId: `chat-${n}`, ref: ref(n), deviceSignature: `sig-chat-${n}` })));
    expect(signed.calls[0]!.slice(0, 1).concat(signed.calls[0]!.slice(2))).toEqual(["chat-1", [ref(1)]]);
    expect(list.map((c) => chatTitleText(c.title))).toEqual(["Launch plan", "x".repeat(80), "", "Renamed"]);
    // Opened titles are kept: only the one that didn't open is asked for again.
    expect(await openChatTitles("/claw", list)).toBe(false);
    expect(sent[1]!.body.chats.map((c) => c.ref)).toEqual([ref(3)]);
  });

  it("doesn't list a chat started by a Spaces message under the message's id", async () => {
    const task = "Reply to message 2e191e4e-0000-4000-8000-000000000001 in this conversation.";
    texts.set(ref(6), task);
    await openChatTitles("/claw", [chat(6)]);
    expect([chat(6).title, task, `${task} Thanks`].map(chatTitleText)).toEqual(["Conversation in Spaces", "Conversation in Spaces", `${task} Thanks`]);
  });

  it("asks for at most 100 at a time, and for nothing when no title is sealed", async () => {
    await openChatTitles("/claw", Array.from({ length: 101 }, (_, n) => chat(1000 + n)));
    expect(sent.map((s) => s.body.chats.length)).toEqual([100, 1]);
    expect(await openChatTitles("/claw", [{ ...chat(5), title: "Plain" }])).toBe(false);
    expect(sent).toHaveLength(2);
  });
});
