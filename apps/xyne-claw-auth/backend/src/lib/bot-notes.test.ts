import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from "jose";

const state = vi.hoisted(() => ({ keys: {} as Record<string, string>, planeKeys: {} as Record<string, string>, kept: new Map<string, Record<string, string>>(), calls: 0, redis: "up" as "up" | "down" | "stuck" }));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32), get spacesDelegationPublicKeys() { return state.keys; }, get clawDataPlanePublicKeys() { return state.planeKeys; } } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../redis.js", () => {
  const answer = async <T>(run: () => T): Promise<T> => {
    state.calls++;
    if (state.redis === "down") throw new Error("down");
    if (state.redis === "stuck") return new Promise<T>(() => undefined);
    return run();
  };
  const redis = {
    hgetall: (key: string) => answer(() => state.kept.get(key) ?? {}),
    // KEEP_LUA of bot-notes.ts, by what it does.
    eval: (_script: string, _keys: number, key: string, field: string, exp: string, note: string, _now: string, unreadable: string) => answer(() => {
      const kept = state.kept.get(key) ?? {};
      if (kept[field] !== unreadable && Number(kept[field]?.split("|")[0] ?? 0) >= Number(exp)) return 0;
      state.kept.set(key, { ...kept, [field]: `${exp}|${note}` });
      return 1;
    }),
  };
  return { redisService: { getConnection: () => redis } };
});

import { BOT_NOTE_HEADER, hasBotNote, keepBotNote, withBotNote } from "./bot-notes.js";

let spacesKey: CryptoKey;
let otherKey: CryptoKey;
beforeAll(async () => {
  const pair = await generateKeyPair("ES256", { extractable: true });
  spacesKey = pair.privateKey;
  otherKey = (await generateKeyPair("ES256")).privateKey;
  state.keys = { "spaces-1": await exportSPKI(pair.publicKey) };
});
beforeEach(() => {
  state.kept.clear();
  state.redis = "up";
  state.calls = 0;
});
afterEach(() => vi.useRealTimers());

/** The notes a Spaces call sends for `workspaceId`, when Spaces refuses the first `refusals` of them. */
async function sent(workspaceId: string, refusals = 0): Promise<Array<string | undefined>> {
  const seen: Array<string | undefined> = [];
  await withBotNote(workspaceId, () => true, async (headers) => {
    seen.push(headers[BOT_NOTE_HEADER]);
    if (seen.length <= refusals) throw new Error("refused");
  }).catch(() => undefined);
  return seen;
}

function note(o: { key?: CryptoKey; typ?: string; aud?: string; seconds?: number } = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ app: "app1", ws: "ws1", bot: "bot1", kind: "event" })
    .setProtectedHeader({ alg: "ES256", kid: "spaces-1", typ: o.typ ?? "claw-bot-note+jwt" })
    .setIssuer("xyne-spaces").setAudience(o.aud ?? "xyne-spaces-api")
    .setIssuedAt(now).setExpirationTime(now + (o.seconds ?? 3600))
    .sign(o.key ?? spacesKey);
}

describe("bot notes", () => {
  it("sends back the workspace's note until it expires", async () => {
    const n = await note();
    expect(await keepBotNote(n)).toBe(true);
    expect(await sent("ws1")).toEqual([n]);
    expect(await sent("ws2")).toEqual([undefined]);
    vi.useFakeTimers({ now: Date.now() + 3601_000, toFake: ["Date"] });
    expect(await sent("ws1")).toEqual([undefined]);
  });

  it("sends only a note it kept there itself", async () => {
    const n = await note();
    await keepBotNote(n);
    const [[key, fields]] = [...state.kept] as [[string, Record<string, string>]];
    const [[field, entry]] = Object.entries(fields) as [[string, string]];
    expect(entry).not.toContain(n);
    state.kept.set(key.replace("ws1", "ws2"), { [field]: entry });
    state.kept.set(key.replace("ws1", "ws3"), { [field]: `${entry.split("|")[0]}|${n}` });
    for (const ws of ["ws2", "ws3"]) expect(await sent(ws)).toEqual([undefined]);
    expect(await sent("ws1")).toEqual([n]);
    // One that can't be read, however long it says it lasts, gives way.
    state.kept.set(key, { [field]: "9999999999|x" });
    await keepBotNote(n);
    expect(await sent("ws1")).toEqual([n]);
  });

  it("keeps only a note Spaces signed", async () => {
    const good = await note();
    await keepBotNote(good);
    for (const bad of [await note({ key: otherKey }), await note({ typ: "claw-event+jwt" }), await note({ aud: "xyne-claw-auth" }), await note({ seconds: -60 }), "not a token"]) {
      expect(await keepBotNote(bad)).toBe(false);
    }
    expect(await sent("ws1")).toEqual([good]);
  });

  it("passes on the refusal of the last note, and any other failure at once", async () => {
    const n = await note();
    await keepBotNote(n);
    const refusal = vi.fn(async () => { throw new Error("refused"); });
    await expect(withBotNote("ws1", () => true, refusal)).rejects.toThrow("refused");
    expect(refusal).toHaveBeenCalledOnce();
    const call = vi.fn(async () => { throw new Error("down"); });
    await expect(withBotNote("ws1", () => false, call)).rejects.toThrow("down");
    expect(call).toHaveBeenCalledOnce();
  });

  it("keeps the note that lasts longer, whichever comes last", async () => {
    const [older, newer] = [await note({ seconds: 5000 }), await note({ seconds: 6000 })];
    for (const n of [older, newer, older]) await keepBotNote(n);
    expect(await sent("ws1")).toEqual([newer]);
  });

  it("the data plane's job ticket comes after the note, and only the data plane signs one", async () => {
    const plane = await generateKeyPair("ES256", { extractable: true });
    state.planeKeys = { "data-plane-1": await exportSPKI(plane.publicKey) };
    const now = Math.floor(Date.now() / 1000);
    const ticket = (key: CryptoKey, kid: string, iss = "xyne-claw-data-plane", om = "om-1", seconds = 80_000) =>
      new SignJWT({ ws: "ws1", om, job: "job-1" }).setProtectedHeader({ alg: "ES256", kid, typ: "claw-job-ticket+jwt" })
        .setIssuer(iss).setAudience("xyne-spaces-api").setIssuedAt(now).setExpirationTime(now + seconds).sign(key);
    const good = await ticket(plane.privateKey, "data-plane-1");
    for (const bad of [await ticket(spacesKey, "spaces-1", "xyne-spaces"), await ticket(otherKey, "data-plane-1")]) expect(await keepBotNote(bad)).toBe(false);
    expect(await keepBotNote(good)).toBe(true);
    expect(await sent("ws1")).toEqual([good]);
    expect(await hasBotNote("ws1")).toBe(false);
    const n = await note();
    await keepBotNote(n);
    expect(await sent("ws1", 1)).toEqual([n, good]);
    // Another approver's newer ticket is tried first and doesn't replace this one.
    const other = await ticket(plane.privateKey, "data-plane-1", undefined, "om-2", 86_400);
    await keepBotNote(other);
    expect(await sent("ws1", 2)).toEqual([n, other, good]);
  });

  it("a note about to end counts as none", async () => {
    await keepBotNote(await note({ seconds: 3600 }));
    expect(await hasBotNote("ws1")).toBe(false);
    await keepBotNote(await note({ seconds: 86_400 }));
    expect(await hasBotNote("ws1")).toBe(true);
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
