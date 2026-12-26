import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A finished turn is found where it is stored when the message that announces it never came. */
const db = vi.hoisted(() => ({ tables: { ChatMessage: [], AgentRun: [] } as Record<string, Array<Record<string, unknown>>>, read: (_model: string): void => undefined }));
vi.hoisted(async () => {
  process.env["ENCRYPTION_KEY"] ||= (await import("node:crypto")).randomBytes(32).toString("hex");
});
vi.mock("../logger.js", async (importOriginal) => ({ ...(await importOriginal<object>()), createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  return { prisma: memoryDb(new Proxy({}, { get: (_t, model: string) => (db.read(model), (db.tables[model] ??= [])) }) as never).client };
});

/** Opened as run s1 delivers it (reveal-answer.test.ts has the rules). */
const plane = vi.hoisted(() => ({ down: false }));
vi.mock("./reveal-answer.js", () => ({
  revealForDelivery: async (sessionId: string, payload: unknown) => {
    if (plane.down) throw new Error("no data plane");
    return JSON.parse(JSON.stringify(payload).replaceAll("⟦ref:r_a⟧", `The answer (${sessionId})`));
  },
}));

const { runAs } = await import("../acl/principal.js");
const { LOOK_EVERY_MS, finishTurn, watchTurns, whenStored } = await import("./stored-turn.js");
const me = <T>(fn: () => T): T => runAs({ kind: "user", userId: "u", ids: ["u"], orgId: "org-1" }, fn);

const m1 = { messageId: "m1", sessionId: "s1" };
const row = (over: Record<string, unknown> = {}) => ({ id: "m1", conversationId: "chat-1", agentSlug: "helper", userId: "u", orgId: "org-1", role: "assistant", content: "", status: "running", parts: null, pendingActions: null, createdAt: new Date(), ...over });
// A real timer keeps its caller's principal; a fake one runs as whoever moves the clock.
const looks = (n: number) => me(() => vi.advanceTimersByTimeAsync(n * LOOK_EVERY_MS));

beforeEach(() => {
  vi.useFakeTimers();
  db.tables = { ChatMessage: [row()], AgentRun: [] };
});
afterEach(() => {
  db.read = () => undefined;
  vi.useRealTimers();
});

describe("a stream waiting for its result", () => {
  it("takes the stored answer as it is delivered, once, with time left for its files and cards", async () => {
    const took: unknown[] = [];
    let waiting = true;
    me(() => whenStored(m1, () => waiting, (turn) => { waiting = false; took.push(turn); }));
    await looks(3);
    expect(took).toEqual([]);
    Object.assign(db.tables["ChatMessage"]![0]!, { content: "⟦ref:r_a⟧", status: "completed", pendingActions: [{ signature: "sig", tool: "⟦ref:r_a⟧" }] });
    await looks(3);
    expect(took).toEqual([]);
    await looks(5);
    expect(took).toEqual([{ content: "The answer (s1)", status: "completed", parts: null, pendingActions: [{ signature: "sig", tool: "The answer (s1)" }] }]);
  });

  it("is left alone once its result came", async () => {
    const took: unknown[] = [];
    let waiting = true;
    me(() => whenStored(m1, () => waiting, (turn) => took.push(turn)));
    db.tables["ChatMessage"] = [row({ status: "completed" })];
    await looks(3);
    waiting = false;
    await looks(5);
    expect(took).toEqual([]);
  });
});

describe("finishTurn", () => {
  const timedOut = { content: "Agent timed out", status: "failed" as const };

  it("writes the result on a message that still runs", async () => {
    expect(await me(() => finishTurn(m1, timedOut))).toBe(timedOut);
    expect(db.tables["ChatMessage"]![0]).toMatchObject(timedOut);
  });

  it("gives the stored answer as it is stored when it can't be opened", async () => {
    plane.down = true;
    db.tables["ChatMessage"] = [row({ content: "⟦ref:r_a⟧", status: "completed" })];
    expect(await me(() => finishTurn(m1, timedOut))).toMatchObject({ content: "⟦ref:r_a⟧", status: "completed" });
    plane.down = false;
  });

  it("keeps an answer that is already stored, and gives that", async () => {
    const stored = { content: "The answer", status: "completed" };
    db.tables["ChatMessage"] = [row(stored)];
    expect(await me(() => finishTurn(m1, timedOut))).toMatchObject(stored);
    expect(db.tables["ChatMessage"]![0]).toMatchObject(stored);
  });
});

describe("a viewer", () => {
  const watch = (ended: (slug: string, status: string) => void) => me(() => watchTurns({ conversationId: "chat-1", agentSlug: "helper", userIds: ["u"] }, ended));

  it("is told once, with how it ended, when a turn it saw running is over and no `done` came", async () => {
    const ended = vi.fn();
    const turns = watch(ended);
    turns.heard({ type: "delta" });
    await looks(3);
    db.tables["AgentRun"] = [{ id: "r1", conversationId: "chat-1", agentSlug: "helper", userId: "u", orgId: "org-1", status: "running", completedAt: null }];
    db.tables["ChatMessage"] = [row({ status: "failed" })];
    await looks(3);
    expect(ended).not.toHaveBeenCalled();
    db.tables["AgentRun"] = [];
    await looks(5);
    expect(ended.mock.calls).toEqual([["helper", "failed"]]);
    turns.stop();
  });

  /** Runs `then` once, as the last read of a look that found the turn over begins. */
  const beforeLastRead = (then: () => void) => {
    let runsRead = 0;
    db.read = (model) => {
      if (model === "AgentRun") return void runsRead++;
      if (runsRead < 2) return;
      db.read = () => undefined;
      then();
    };
  };

  it.each([
    ["its `done` came", (turns: ReturnType<typeof watch>) => turns.heard({ type: "done" })],
    ["a new turn began", () => void (db.tables["ChatMessage"] = [row({ id: "m2" })])],
  ])("is told nothing when %s while the last answer is read", async (_name, news) => {
    const ended = vi.fn();
    const turns = watch(ended);
    db.tables["ChatMessage"] = [row({ status: "completed" })];
    turns.running("helper");
    const came = vi.fn(() => news(turns));
    beforeLastRead(came);
    await looks(5);
    expect(came).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();
    turns.stop();
  });

  it("is still told when that read fails at first", async () => {
    const ended = vi.fn();
    const turns = watch(ended);
    db.tables["ChatMessage"] = [row({ status: "completed" })];
    turns.running("helper");
    beforeLastRead(() => { throw new Error("database away"); });
    await looks(2);
    expect(ended).not.toHaveBeenCalled();
    await looks(3);
    expect(ended.mock.calls).toEqual([["helper", "completed"]]);
    turns.stop();
  });

  it("is told of each agent's turn on its own", async () => {
    const ended = vi.fn();
    const turns = watch(ended);
    turns.running("helper");
    turns.running("reviewer");
    turns.heard({ type: "done", agentSlug: "reviewer" });
    db.tables["ChatMessage"] = [row({ status: "completed" })];
    await looks(3);
    expect(ended.mock.calls).toEqual([["helper", "completed"]]);
    turns.stop();
  });

  it("is told nothing after a `done`, for a card that changed later, or when it left", async () => {
    const ended = vi.fn();
    db.tables["ChatMessage"] = [];
    const [done, idle, left] = [watch(ended), watch(ended), watch(ended)];
    done.heard({ type: "delta" });
    done.heard({ type: "done" });
    done.heard({ type: "ui-flow" });
    left.heard({ type: "delta" });
    left.stop();
    await looks(4);
    expect(ended).not.toHaveBeenCalled();
    done.stop();
    idle.stop();
  });
});
