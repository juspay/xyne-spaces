import { beforeEach, describe, expect, it, vi } from "vitest";

const lists = vi.hoisted(() => new Map<string, string[]>());
/** Stands in for the pod that owns the account: runs while the caller waits. */
const owner = vi.hoisted(() => ({ act: undefined as undefined | (() => Promise<void>) }));

vi.mock("../../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("./commands.js", () => ({ forgetActiveRun: vi.fn() }));
vi.mock("./hosted-files.js", () => ({ hostFile: vi.fn() }));
vi.mock("../../redis.js", () => {
  const lpush = async (k: string, v: string) => lists.set(k, [v, ...(lists.get(k) ?? [])]).get(k)!.length;
  const multi = () => {
    const steps: Array<() => Promise<unknown>> = [];
    const chain = {
      lpush: (k: string, v: string) => (steps.push(() => lpush(k, v)), chain),
      expire: () => chain,
      exec: async () => {
        for (const step of steps) await step();
      },
    };
    return chain;
  };
  const redis = {
    multi,
    del: async (k: string) => (lists.delete(k) ? 1 : 0),
    lrem: async (k: string, _n: number, v: string) => {
      const list = lists.get(k) ?? [];
      const at = list.indexOf(v);
      if (at >= 0) list.splice(at, 1);
      return at >= 0 ? 1 : 0;
    },
    blpop: async (k: string) => {
      await owner.act?.();
      const v = lists.get(k)?.shift();
      return v ? [k, v] : null;
    },
    quit: async () => "OK",
  };
  return { redisService: { getConnection: () => ({ ...redis, duplicate: () => redis }) } };
});

const { readNote } = await import("../../lib/session-note.js");
const { enqueueAndWait, outboxKey, postOutboxReply } = await import("./delivery.js");

const KEY = outboxKey("acc-1");
const item = { kind: "text", chatId: "919", text: "hello" } as const;

describe("enqueueAndWait", () => {
  beforeEach(() => {
    lists.clear();
    owner.act = undefined;
  });

  it("queues the item sealed for its account and returns the owner's answer", async () => {
    owner.act = async () => {
      const raw = lists.get(KEY)!.pop()!;
      expect(raw).not.toContain("hello");
      expect(readNote(outboxKey("acc-2"), raw)).toBeNull();
      const request = readNote<{ text: string; replyKey: string }>(KEY, raw)!;
      expect(request.text).toBe("hello");
      await postOutboxReply(request.replyKey, { ok: true });
      expect(lists.get(request.replyKey)![0]).toMatch(/^n1\./);
    };
    expect(await enqueueAndWait("acc-1", item)).toEqual({ ok: true });
  });

  it("does not take a plain answer for the owner's", async () => {
    owner.act = async () => {
      const { replyKey } = readNote<{ replyKey: string }>(KEY, lists.get(KEY)!.pop()!)!;
      lists.set(replyKey, [JSON.stringify({ ok: true })]);
    };
    expect(await enqueueAndWait("acc-1", item)).toMatchObject({ ok: false });
  });

  it("takes the item back when nobody sent it in time, and leaves the others", async () => {
    lists.set(KEY, ["another"]);
    expect(await enqueueAndWait("acc-1", item)).toMatchObject({ ok: false });
    expect(lists.get(KEY)).toEqual(["another"]);
  });
});
