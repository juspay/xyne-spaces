import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.mock is hoisted above imports, so any variables its factory references must
// be created with vi.hoisted (also hoisted) — otherwise they're in the TDZ when
// the factory runs. getMock stands in for redis.get(busyKey); getConnMock for
// redisService.getConnection().
const { getMock, getConnMock, delMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  getConnMock: vi.fn(),
  delMock: vi.fn(),
}));

vi.mock("../redis.js", () => ({
  redisService: { getConnection: getConnMock },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { isSlotBusy, releaseSlot, tryAcquireSlot, getSlotOwner, attachSlotSession, enqueueMessage, dequeueMessage, dropOldQueue, peekQueue, type QueuedMessage } from "./message-queue.js";
import { readNote, signNote } from "./session-note.js";

const META = "sealed:claw:busymeta:conv-1:ask-ai";

describe("releaseSlot key scoping (twin-slot leak regression, 2026-08-19)", () => {
  beforeEach(() => {
    delMock.mockReset();
    getConnMock.mockReset();
    getConnMock.mockReturnValue({ del: delMock });
  });

  it("releases the 3-part per-user key for a digital-twin run WHEN the scope is passed", async () => {
    await releaseSlot("conv-1", "digital-twin", undefined, "user-9");
    expect(delMock).toHaveBeenCalledWith("claw:busy:conv-1:digital-twin:user-9");
  });

  it("releases the WRONG (2-part) key for a twin run when the scope is omitted — the bug", async () => {
    // This is exactly what webhook.ts:4817 did before the fix: releasing a twin
    // slot without resultUserScope targets the 2-part key, misses the real
    // 3-part marker, and leaks the slot for the full BUSY_TTL (20m). The run
    // handler MUST pass the twin scope; this pins that the omission mis-keys.
    await releaseSlot("conv-1", "digital-twin");
    expect(delMock).toHaveBeenCalledWith("claw:busy:conv-1:digital-twin");
    expect(delMock).not.toHaveBeenCalledWith("claw:busy:conv-1:digital-twin:user-9");
  });

  it("stays 2-part (unscoped) for a non-twin agent regardless of scope arg", async () => {
    await releaseSlot("conv-1", "ask-ai", undefined, "user-9");
    expect(delMock).toHaveBeenCalledWith("claw:busy:conv-1:ask-ai");
  });
});

describe("isSlotBusy", () => {
  beforeEach(() => {
    getMock.mockReset();
    getConnMock.mockReset();
    getConnMock.mockReturnValue({ get: getMock });
  });

  it("returns true when a busy marker is present (a run is active)", async () => {
    getMock.mockResolvedValue("pod-1730000000-abc123"); // a live slot token
    await expect(isSlotBusy("conv-1", "ask-ai")).resolves.toBe(true);
    expect(getMock).toHaveBeenCalledWith("claw:busy:conv-1:ask-ai");
  });

  it("returns false when no marker is present (idle conversation)", async () => {
    getMock.mockResolvedValue(null);
    await expect(isSlotBusy("conv-1", "ask-ai")).resolves.toBe(false);
  });

  it("fails OPEN (returns false) on a Redis error so an outage can't block all approvals", async () => {
    getConnMock.mockImplementation(() => {
      throw new Error("redis unreachable");
    });
    await expect(isSlotBusy("conv-1", "ask-ai")).resolves.toBe(false);
  });

  it("returns false (and never touches Redis) when ids are missing", async () => {
    await expect(isSlotBusy("", "ask-ai")).resolves.toBe(false);
    await expect(isSlotBusy("conv-1", "")).resolves.toBe(false);
    expect(getMock).not.toHaveBeenCalled();
  });

  it("uses a per-user busy key for the digital-twin agent", async () => {
    getMock.mockResolvedValue("token");
    await isSlotBusy("conv-1", "digital-twin", "user-9");
    expect(getMock).toHaveBeenCalledWith("claw:busy:conv-1:digital-twin:user-9");
  });
});

describe("slot owner metadata (same-user interrupt source of truth)", () => {
  let setLocal: ReturnType<typeof vi.fn>;
  let getLocal: ReturnType<typeof vi.fn>;
  let pexpireLocal: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    getConnMock.mockReset();
    setLocal = vi.fn().mockResolvedValue("OK");
    getLocal = vi.fn();
    pexpireLocal = vi.fn().mockResolvedValue(1);
    getConnMock.mockReturnValue({ set: setLocal, get: getLocal, pexpire: pexpireLocal });
  });

  it("tryAcquireSlot stamps the owner userId on the meta key when the slot is won", async () => {
    setLocal.mockResolvedValueOnce("OK");
    const token = await tryAcquireSlot("conv-1", "ask-ai", undefined, "user-7");
    expect(token).toBeTruthy();
    expect(setLocal).toHaveBeenCalledWith("claw:busy:conv-1:ask-ai", expect.any(String), "PX", expect.any(Number), "NX");
    expect(readNote(META, setLocal.mock.calls.find((c) => c[0] === META)![1])).toEqual({ userId: "user-7" });
    expect(setLocal).toHaveBeenCalledWith(META, expect.any(String), "PX", expect.any(Number));
  });

  it("tryAcquireSlot writes no meta when the slot is already held", async () => {
    setLocal.mockResolvedValueOnce(null);
    const token = await tryAcquireSlot("conv-1", "ask-ai", undefined, "user-7");
    expect(token).toBeNull();
    expect(setLocal).toHaveBeenCalledTimes(1);
  });

  it("tryAcquireSlot writes no meta when no ownerUserId is given (back-compat)", async () => {
    setLocal.mockResolvedValueOnce("OK");
    await tryAcquireSlot("conv-1", "ask-ai");
    expect(setLocal).toHaveBeenCalledTimes(1);
  });

  it("getSlotOwner returns the parsed {userId, sessionId}", async () => {
    getLocal.mockResolvedValue(signNote(META, { userId: "u1", sessionId: "s1" }));
    await expect(getSlotOwner("conv-1", "ask-ai")).resolves.toEqual({ userId: "u1", sessionId: "s1" });
    expect(getLocal).toHaveBeenCalledWith(META);
  });

  it("getSlotOwner takes only the slot's own record", async () => {
    for (const raw of [JSON.stringify({ userId: "u1", sessionId: "s1" }), signNote("sealed:claw:busymeta:conv-2:ask-ai", { userId: "u1", sessionId: "s1" })]) {
      getLocal.mockResolvedValue(raw);
      await expect(getSlotOwner("conv-1", "ask-ai")).resolves.toBeNull();
    }
  });

  it("getSlotOwner returns null when no meta is present", async () => {
    getLocal.mockResolvedValue(null);
    await expect(getSlotOwner("conv-1", "ask-ai")).resolves.toBeNull();
  });

  it("getSlotOwner fails safe to null on a Redis error", async () => {
    getConnMock.mockImplementation(() => { throw new Error("down"); });
    await expect(getSlotOwner("conv-1", "ask-ai")).resolves.toBeNull();
  });

  it("attachSlotSession merges the sessionId while preserving the ownerUserId", async () => {
    getLocal.mockResolvedValue(signNote(META, { userId: "u1" }));
    await attachSlotSession("conv-1", "ask-ai", "sess-9");
    expect(readNote(META, setLocal.mock.calls.find((c) => c[0] === META)![1])).toEqual({ userId: "u1", sessionId: "sess-9" });
    expect(setLocal).toHaveBeenCalledWith(META, expect.any(String), "PX", expect.any(Number));
  });

  it("attachSlotSession only refreshes TTL when the sessionId is already stamped", async () => {
    getLocal.mockResolvedValue(signNote(META, { userId: "u1", sessionId: "sess-9" }));
    await attachSlotSession("conv-1", "ask-ai", "sess-9");
    expect(setLocal).not.toHaveBeenCalled();
    expect(pexpireLocal).toHaveBeenCalledWith(META, expect.any(Number));
  });
});

describe("enqueueMessage", () => {
  it("gives the queue list a time to live, so held markers do not outlive their runs", async () => {
    const evalMock = vi.fn(async () => [1, 1, 1, 1]);
    getConnMock.mockReturnValue({ eval: evalMock });
    expect((await enqueueMessage({ conversationId: "c", agentSlug: "a", eventId: "e" } as QueuedMessage)).enqueued).toBe(true);
    const args = evalMock.mock.calls[0] as unknown[];
    expect(args[0]).toContain("EXPIRE");
    expect(args[args.length - 1]).toBe(String(2 * 60 * 60));
  });

  it("drops what the release before left waiting, and says how many", async () => {
    const [llen, del] = [vi.fn(), vi.fn()];
    const multi = { llen: (k: string) => (llen(k), multi), del: (k: string) => (del(k), multi), exec: async () => [[null, 2], [null, 1]] };
    getConnMock.mockReturnValue({ multi: () => multi });
    expect(await dropOldQueue("c1", "digital-twin", "u1")).toBe(2);
    expect(llen).toHaveBeenCalledWith("claw:mq:c1:digital-twin:u1");
    expect(del).toHaveBeenCalledWith("claw:mq:c1:digital-twin:u1");
  });

  it("gives back only what was queued for the same conversation, and goes on past anything else", async () => {
    const lists = new Map<string, string[]>();
    getConnMock.mockReturnValue({
      eval: async (_lua: string, _n: number, key: string, _seen: string, _id: string, entry: string) => [1, lists.set(key, [...(lists.get(key) ?? []), entry]).get(key)!.length, 0, 0],
      lpop: async (key: string) => lists.get(key)?.shift() ?? null,
      lrange: async (key: string) => lists.get(key) ?? [],
    });
    const msg = (conversationId: string) => ({ conversationId, agentSlug: "a", eventId: `e-${conversationId}`, userId: "u" }) as QueuedMessage;
    await enqueueMessage(msg("c1"));
    await enqueueMessage(msg("c2"));
    lists.set("sealed:claw:mq:c1:a", ["", JSON.stringify(msg("c1")), lists.get("sealed:claw:mq:c2:a")![0]!, ...lists.get("sealed:claw:mq:c1:a")!]);
    expect(await peekQueue("c1", "a")).toEqual([msg("c1")]);
    const unread = vi.fn();
    expect(await dequeueMessage("c1", "a", undefined, unread)).toEqual(msg("c1"));
    expect(unread).toHaveBeenCalledTimes(3);
    expect(await dequeueMessage("c1", "a", undefined, unread)).toBeNull();
  });
});
