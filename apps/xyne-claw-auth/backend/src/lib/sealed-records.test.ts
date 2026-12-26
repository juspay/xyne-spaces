import { beforeEach, describe, expect, it, vi } from "vitest";

/** What claw-auth keeps in Redis opens only at the key it wrote it to. */
const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../redis.js", () => {
  const get = async (k: string) => store.get(k) ?? null;
  const set = async (k: string, v: string) => (store.set(k, v), "OK");
  const del = async (...ks: string[]) => ks.filter((k) => store.delete(k)).length;
  const multi = () => {
    const steps: Array<() => Promise<unknown>> = [];
    const chain = {
      get: (k: string) => (steps.push(() => get(k)), chain),
      set: (k: string, v: string) => (steps.push(() => set(k, v)), chain),
      del: (k: string) => (steps.push(() => del(k)), chain),
      exec: async () => {
        const replies: Array<[null, unknown]> = [];
        for (const step of steps) replies.push([null, await step()]);
        return replies;
      },
    };
    return chain;
  };
  const sets = new Map<string, Set<string>>();
  const sadd = async (k: string, v: string) => (sets.set(k, (sets.get(k) ?? new Set()).add(v)), 1);
  const smembers = async (k: string) => [...(sets.get(k) ?? [])];
  const srem = async (k: string, v: string) => (sets.get(k)?.delete(v) ? 1 : 0);
  return { redisService: { getConnection: () => ({ get, set, del, multi, sadd, smembers, srem }) } };
});
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../db.js", () => ({ prisma: {} }));

const { createOAuthState, takeOAuthState } = await import("../surfaces/slack/oauth-state.js");
const { markSdlcRun, sdlcRunChannelId } = await import("./sdlc-run-tools.js");
const { stashDeliveredFiles, readDeliveredFiles } = await import("./local-harness.js");
const { chatTargetFor, rememberChatTarget, activeRun, rememberActiveRun } = await import("../surfaces/messaging/commands.js");
const { loadChatState, mergeChatState } = await import("../surfaces/messaging/threads/state.js");
const { listPendingEvals, saveEvalState } = await import("./eval-run.js");
const { parkOptions, peekOption } = await import("../surfaces/messaging/cards.js");

type Kept = { name: string; write: (id: string) => Promise<unknown>; read: (id: string) => Promise<unknown>; empty: unknown };
const target = { channel: "whatsapp", connectedSurfaceId: "acc-1", chatId: "chat-1", senderId: "s-1" } as never;
const KEPT: Kept[] = [
  { name: "the hub a run started in", write: (id) => markSdlcRun(id, "channel-1"), read: (id) => sdlcRunChannelId(id), empty: null },
  { name: "files a desktop run delivered", write: (id) => stashDeliveredFiles(id, [{ fileName: "a", mimeType: "text/plain", data: "" }]), read: (id) => readDeliveredFiles(id), empty: [] },
  { name: "the chat a conversation answers in", write: (id) => rememberChatTarget(id, target), read: (id) => chatTargetFor(id), empty: null },
  { name: "the run working in a chat", write: (id) => rememberActiveRun("acc-1", id, { sessionId: "s", agentSlug: "a", startedAt: 1 }), read: (id) => activeRun("acc-1", id), empty: null },
  { name: "what is known in a chat", write: (id) => mergeChatState("acc-1", id, { city: "Pune" }), read: async (id) => (await loadChatState("acc-1", id)).slots, empty: {} },
  { name: "a card's option", write: (id) => parkOptions("acc-1", [{ token: id, option: { action: { kind: "answer" }, chatId: "c", senderId: "s-1" } as never }]), read: (id) => peekOption("acc-1", id), empty: null },
];

beforeEach(() => store.clear());

describe("records claw-auth keeps in Redis", () => {
  it.each(KEPT)("$name: read back where it was written, not plain and not from another key", async ({ write, read, empty }) => {
    await write("one");
    const [key, sealed] = [...store].find(([k]) => k.endsWith("one"))!;
    expect(key.startsWith("sealed:")).toBe(true);
    expect(await read("one")).not.toEqual(empty);

    store.set(key.replace(/one$/, "two"), sealed);
    expect(await read("two")).toEqual(empty);
    store.set(key.replace(/one$/, "three"), JSON.stringify({ channelId: "channel-1" }));
    expect(await read("three")).toEqual(empty);
  });

  it("a pending eval opens under its own id only", async () => {
    await saveEvalState({ id: "one", userId: "u-1" } as never);
    await saveEvalState({ id: "two", userId: "u-2" } as never);
    store.set("sealed:eval:pending:two", store.get("sealed:eval:pending:one")!);
    expect((await listPendingEvals()).map((e) => e.id)).toEqual(["one"]);
  });

  it("a Slack install's state is taken once, and only under its own id", async () => {
    const state = await createOAuthState({ orgId: "org-1", userId: "u-1", surfaceAgentId: "sa-1" });
    const [key, sealed] = [...store][0]!;
    store.set(key.replace(state, "other"), sealed);
    expect(await takeOAuthState("other")).toBeNull();
    expect(await takeOAuthState(state)).toMatchObject({ orgId: "org-1", userId: "u-1" });
    expect(await takeOAuthState(state)).toBeNull();
  });
});
