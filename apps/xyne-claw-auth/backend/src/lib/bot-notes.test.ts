import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from "jose";

const state = vi.hoisted(() => ({ keys: {} as Record<string, string>, hashes: new Map<string, Map<string, string>>(), calls: 0, redis: "up" as "up" | "down" | "stuck" }));
vi.mock("../config.js", () => ({ CONFIG: { get spacesDelegationPublicKeys() { return state.keys; } } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../redis.js", () => {
  const answer = async <T>(run: () => T): Promise<T> => {
    state.calls++;
    if (state.redis === "down") throw new Error("down");
    if (state.redis === "stuck") return new Promise<T>(() => undefined);
    return run();
  };
  const redis = {
    hget: (key: string, field: string) => answer(() => state.hashes.get(key)?.get(field) ?? null),
    hgetall: (key: string) => answer(() => Object.fromEntries(state.hashes.get(key) ?? [])),
    // The two scripts of bot-notes.ts, by what they do.
    eval: (script: string, _keys: number, key: string, field: string, value: string, note?: string) => answer(() => {
      const hash = state.hashes.get(key) ?? new Map<string, string>();
      state.hashes.set(key, hash);
      if (script.includes("HDEL")) return hash.get(field) === value ? Number(hash.delete(field)) : 0;
      if (Number(hash.get(field)?.split("|")[0] ?? 0) >= Number(value)) return 0;
      hash.set(field, `${value}|${note}`);
      return 1;
    }),
  };
  return { redisService: { getConnection: () => redis } };
});

import { BOT_NOTE_HEADER, hasDayNote, keepBotNote, withBotNote, type NoteAnswer } from "./bot-notes.js";

let spacesKey: CryptoKey;
let otherKey: CryptoKey;
beforeAll(async () => {
  const pair = await generateKeyPair("ES256", { extractable: true });
  spacesKey = pair.privateKey;
  otherKey = (await generateKeyPair("ES256")).privateKey;
  state.keys = { "spaces-1": await exportSPKI(pair.publicKey) };
});
beforeEach(() => {
  state.hashes.clear();
  state.redis = "up";
  state.calls = 0;
});
afterEach(() => vi.useRealTimers());

/** The notes a Spaces call sends for `workspaceId`, when Spaces answers `said` to the first `refusals` of them. */
async function sent(workspaceId: string, refusals = 0, said: NoteAnswer = "refused"): Promise<Array<string | undefined>> {
  const seen: Array<string | undefined> = [];
  await withBotNote(workspaceId, () => said, async (headers) => {
    seen.push(headers[BOT_NOTE_HEADER]);
    if (seen.length <= refusals) throw new Error("refused");
  }).catch(() => undefined);
  return seen;
}

function note(o: { key?: CryptoKey; typ?: string; aud?: string; seconds?: number; job?: string | undefined } = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(o.job ? { ws: "ws1", kind: "job", person: o.job } : { app: "app1", ws: "ws1", bot: "bot1", kind: "event" })
    .setProtectedHeader({ alg: "ES256", kid: "spaces-1", typ: o.typ ?? "claw-bot-note+jwt" })
    .setIssuer("xyne-spaces").setAudience(o.aud ?? "xyne-spaces-api")
    .setIssuedAt(now).setExpirationTime(now + (o.seconds ?? 3600))
    .sign(o.key ?? spacesKey);
}

describe("bot notes", () => {
  it("sends back the workspace's day note until it expires", async () => {
    const n = await note();
    expect(await keepBotNote(n)).toBe(true);
    expect(await sent("ws1")).toEqual([n]);
    expect(await sent("ws2")).toEqual([undefined]);
    vi.useFakeTimers({ now: Date.now() + 3601_000, toFake: ["Date"] });
    expect(await sent("ws1")).toEqual([undefined]);
  });

  it("keeps only a note Spaces signed", async () => {
    const good = await note();
    await keepBotNote(good);
    for (const bad of [await note({ key: otherKey }), await note({ typ: "claw-event+jwt" }), await note({ aud: "xyne-claw-auth" }), await note({ seconds: -60 }), "not a token"]) {
      expect(await keepBotNote(bad)).toBe(false);
    }
    expect(await sent("ws1")).toEqual([good]);
  });

  it("goes to the next note only when Spaces refuses one, and last goes without", async () => {
    const [day, alice, bob] = [await note(), await note({ job: "alice", seconds: 5000 }), await note({ job: "bob", seconds: 9000 })];
    for (const n of [day, alice, bob]) await keepBotNote(n);
    expect(await sent("ws1")).toEqual([day]);
    expect(await sent("ws1", 2)).toEqual([day, bob, alice]);
    expect(await sent("ws1", 3)).toEqual([day, bob, alice, undefined]);
    const call = vi.fn(async () => { throw new Error("down"); });
    await expect(withBotNote("ws1", () => null, call)).rejects.toThrow("down");
    expect(call).toHaveBeenCalledOnce();
  });

  it("forgets the note of someone who has left, not one refused for another reason", async () => {
    const [alice, bob] = [await note({ job: "alice", seconds: 5000 }), await note({ job: "bob", seconds: 9000 })];
    for (const n of [alice, bob]) await keepBotNote(n);
    expect(await sent("ws1", 1)).toEqual([bob, alice]);
    expect(await sent("ws1", 1, "gone")).toEqual([bob, alice]);
    expect(await sent("ws1")).toEqual([alice]);
  });

  it("keeps the note that lasts longer, whichever comes last", async () => {
    for (const job of [undefined, "alice"]) {
      const [older, newer] = [await note({ job, seconds: 5000 }), await note({ job, seconds: 6000 })];
      for (const n of [older, newer, older]) await keepBotNote(n);
      expect((await sent("ws1", 1))[job ? 1 : 0]).toBe(newer);
    }
  });

  it("a day note about to end counts as none", async () => {
    await keepBotNote(await note({ seconds: 3600 }));
    expect(await hasDayNote("ws1")).toBe(false);
    await keepBotNote(await note({ seconds: 86_400 }));
    expect(await hasDayNote("ws1")).toBe(true);
  });

  it("goes on without a note when Redis fails", async () => {
    state.redis = "down";
    expect(await keepBotNote(await note())).toBe(false);
    expect(await sent("ws1")).toEqual([undefined]);
  });

  it("waits for a stuck Redis once, then not at all for a while", async () => {
    state.redis = "stuck";
    const started = Date.now();
    for (let i = 0; i < 5; i++) expect(await sent("ws1")).toEqual([undefined]);
    expect(state.calls).toBe(1);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
