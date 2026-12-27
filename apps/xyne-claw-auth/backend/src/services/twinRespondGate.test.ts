import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Characterization tests for the Digital Twin respond/ignore gate (claw-auth
// client side). They pin what the data plane's gate is asked with, the
// gate-event inputs, the pattern/recall ordering + caps and the recordTwinSilence
// upsert args, so the gate can be restructured without changing behaviour.
//
// getMemoryProvider() and createLogger() run at import time, so every mock is
// defined via vi.hoisted before the module is imported.

const mocks = vi.hoisted(() => ({
  groupBy: vi.fn(),
  findMany: vi.fn(),
  upsert: vi.fn(),
  recall: vi.fn(),
  listClawMessages: vi.fn(),
  resolveAuthForUser: vi.fn(),
  recordGateEvent: vi.fn(),
  loggerWarn: vi.fn(),
  twinShouldLook: vi.fn(),
}));

vi.mock("../db.js", () => ({
  prisma: { twinBehaviorSignal: { groupBy: mocks.groupBy, findMany: mocks.findMany, upsert: mocks.upsert } },
}));
vi.mock("xyne-claw-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("xyne-claw-shared")>()),
  getMemoryProvider: () => ({ recall: mocks.recall }),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/messages", () => ({ listClawMessages: mocks.listClawMessages }));
vi.mock("./userMemoryFetcher.js", () => ({ resolveAuthForUser: mocks.resolveAuthForUser }));
vi.mock("./digitalTwinPipelineEvents.js", () => ({ recordGateEvent: mocks.recordGateEvent }));
vi.mock("../lib/twin-texts.js", () => ({ twinShouldLook: mocks.twinShouldLook }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ warn: mocks.loggerWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));

import { FAIL_CLOSED, recordTwinSilence, shouldTwinRespond } from "./twinRespondGate.js";

const BANK_ID = "xyne-digital-twin";
const TRIAGE_QUERY =
  "when the user responds versus ignores messages and @mentions — who and what they engage with vs stay silent on";
const BROAD_QUERY =
  "how the user decides when to respond to or ignore messages and @mentions; their response patterns and what they ignore";
const USER_TAG = "user:u1";
const TRIAGE_TAG = "subsystem:triage";

type Hit = { text: string; tags?: string[] };
const triageHit = (text: string): Hit => ({ text, tags: [USER_TAG, TRIAGE_TAG] });
const userHit = (text: string): Hit => ({ text, tags: [USER_TAG] });

const MENTION = { content: "ENC:v1|tk-1|AAAA", note: "signed" };
const marker = (n: number) => `⟦ref:r_${String(n).repeat(24)}⟧`;
const DECIDED = { respond: true, confidence: 0.9, reason: marker(1), preview: marker(2), records: marker(3), trace: marker(4) };

function setRecall(hits: { triage?: Hit[]; broad?: Hit[] }): void {
  mocks.recall.mockImplementation(async (_bank: string, query: string) => {
    if (query === TRIAGE_QUERY) return hits.triage ?? [];
    if (query === BROAD_QUERY) return hits.broad ?? [];
    throw new Error(`unexpected query ${query}`);
  });
}

type Where = Record<string, unknown>;
/** findMany is called concurrently (corrections + ignored examples), so dispatch on `where`. */
function setFindMany(rows: {
  corrections?: Array<{ channelType: string | null; triggerPreview: string | null }>;
  ignored?: Array<{ channelType: string | null; triggerPreview: string | null }>;
}): void {
  mocks.findMany.mockImplementation(async ({ where }: { where: Where }) => {
    if (where["shouldHaveResponded"] === true) return rows.corrections ?? [];
    if (where["outcome"] === "ignored") return rows.ignored ?? [];
    throw new Error(`unexpected findMany where ${JSON.stringify(where)}`);
  });
}

/** groupBy dispatches on the scoping key in `where`. Missing scope → no rows (ratio() → null). */
function setGroupBy(groups: { overall?: [number, number]; channel?: [number, number]; sender?: [number, number] }): void {
  mocks.groupBy.mockImplementation(async ({ where }: { where: Where }) => {
    const pick = where["channelId"] !== undefined ? groups.channel : where["actorId"] !== undefined ? groups.sender : groups.overall;
    if (!pick) return [];
    return [
      { outcome: "responded", _count: { _all: pick[0] } },
      { outcome: "ignored", _count: { _all: pick[1] } },
    ];
  });
}

/** What the gate was asked with, beside the mention. */
function known(): Record<string, unknown> {
  expect(mocks.twinShouldLook).toHaveBeenCalledTimes(1);
  const [mention, rest] = mocks.twinShouldLook.mock.calls[0]!;
  expect(mention).toBe(MENTION);
  return rest as Record<string, unknown>;
}
function gateEventInput(): Record<string, unknown> {
  expect(mocks.recordGateEvent).toHaveBeenCalledTimes(1);
  return mocks.recordGateEvent.mock.calls[0]![0] as Record<string, unknown>;
}

beforeEach(() => {
  for (const m of [
    mocks.groupBy,
    mocks.findMany,
    mocks.upsert,
    mocks.recall,
    mocks.listClawMessages,
    mocks.resolveAuthForUser,
    mocks.recordGateEvent,
    mocks.loggerWarn,
    mocks.twinShouldLook,
  ]) {
    m.mockReset();
  }
  mocks.recordGateEvent.mockResolvedValue("evt");
  mocks.upsert.mockResolvedValue({});
  mocks.resolveAuthForUser.mockResolvedValue({ token: "auth" });
  mocks.listClawMessages.mockResolvedValue([]);
  setRecall({});
  setFindMany({});
  setGroupBy({});
  mocks.twinShouldLook.mockResolvedValue(DECIDED);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("shouldTwinRespond: what the gate is asked with", () => {
  it("stays silent for an event with no sealed message, and records that", async () => {
    expect(await shouldTwinRespond("u1", { mention: undefined, conversationId: "c1", sourceMessageId: "msg1" })).toBe(FAIL_CLOSED);
    expect(mocks.twinShouldLook).not.toHaveBeenCalled();
    expect(mocks.recall).not.toHaveBeenCalled();
    expect(gateEventInput()).toStrictEqual({ userId: "u1", sourceMessageId: "msg1", error: "the event has no sealed message", durationMs: expect.any(Number) });
  });

  it("passes the sealed mention and everything known, corrections first", async () => {
    setGroupBy({ overall: [3, 1], channel: [2, 2], sender: [1, 0] });
    setRecall({ triage: [triageHit("t1")], broad: [userHit("b1")] });
    setFindMany({
      corrections: [{ channelType: "dm", triggerPreview: marker(5) }],
      ignored: [{ channelType: "channel", triggerPreview: marker(6) }],
    });
    mocks.listClawMessages.mockResolvedValue([{ id: "m1" }]);

    await shouldTwinRespond("u1", {
      mention: MENTION,
      channelName: "general",
      channelId: "ch1",
      conversationId: "conv1",
      senderName: "alice",
      senderId: "s1",
      sourceMessageId: "msg1",
    });

    expect(known()).toStrictEqual({
      channelName: "general",
      senderName: "alice",
      patterns: [
        `CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (dm): "${marker(5)}". Lean toward REPLYING to similar messages.`,
        "t1",
        "b1",
        `Previously IGNORED (channel): "${marker(6)}"`,
      ],
      stats: "overall responded 3/4; in #general responded 2/4; to @alice responded 1/1",
      inThread: true,
    });
    expect(mocks.resolveAuthForUser).toHaveBeenCalledWith("u1");
    expect(mocks.listClawMessages).toHaveBeenCalledWith({ senderId: "u1", conversationId: "conv1", limit: 1 }, { token: "auth" });
    expect(mocks.groupBy).toHaveBeenCalledWith({ by: ["outcome"], where: { userId: "u1" }, _count: { _all: true } });
    expect(mocks.groupBy).toHaveBeenCalledWith({ by: ["outcome"], where: { userId: "u1", channelId: "ch1" }, _count: { _all: true } });
    expect(mocks.groupBy).toHaveBeenCalledWith({ by: ["outcome"], where: { userId: "u1", actorId: "s1" }, _count: { _all: true } });
  });

  it("without conversationId: inThread is false and no messages are read", async () => {
    await shouldTwinRespond("u1", { mention: MENTION, channelName: "general", senderName: "alice" });
    expect(known()["inThread"]).toBe(false);
    expect(mocks.listClawMessages).not.toHaveBeenCalled();
    expect(mocks.resolveAuthForUser).not.toHaveBeenCalled();
  });

  it("passes the minimum when every optional arg is absent or empty", async () => {
    await shouldTwinRespond("u1", { mention: MENTION, channelName: "", channelId: "", senderName: "", senderId: "", sourceMessageId: "" });
    expect(known()).toStrictEqual({ patterns: [], inThread: false });
    // Only the overall ratio is read when there is no channel/sender to scope by.
    expect(mocks.groupBy).toHaveBeenCalledTimes(1);
    expect(mocks.groupBy).toHaveBeenCalledWith({ by: ["outcome"], where: { userId: "u1" }, _count: { _all: true } });
    expect(Object.keys(gateEventInput()).sort()).toEqual(["decided", "durationMs", "userId"]);
  });

  it("names the scope generically when channel/sender names are missing", async () => {
    setGroupBy({ overall: [4, 0], channel: [1, 1], sender: [0, 2] });
    await shouldTwinRespond("u1", { mention: MENTION, channelId: "ch1", senderId: "s1" });
    expect(known()["stats"]).toBe("overall responded 4/4; in this channel responded 1/2; to this person responded 0/2");
  });

  it("drops scoped stats that have no history", async () => {
    setGroupBy({ overall: [2, 2] });
    await shouldTwinRespond("u1", { mention: MENTION, channelId: "ch1", senderId: "s1" });
    expect(known()["stats"]).toBe("overall responded 2/4");
  });
});

describe("shouldTwinRespond: best-effort reads", () => {
  it("still asks the gate when every read fails, sending no patterns and no stats", async () => {
    mocks.recall.mockRejectedValue(new Error("hindsight down"));
    mocks.findMany.mockRejectedValue(new Error("db down"));
    mocks.groupBy.mockRejectedValue(new Error("db down"));
    mocks.listClawMessages.mockRejectedValue(new Error("spaces down"));
    const d = await shouldTwinRespond("u1", { mention: MENTION, conversationId: "conv1" });
    expect(d).toMatchObject({ respond: true, confidence: 0.9 });
    expect(known()).toStrictEqual({ patterns: [], inThread: false });
  });

  it("inThread is false when the user has no spaces auth, and when they authored nothing there", async () => {
    mocks.resolveAuthForUser.mockResolvedValue(null);
    await shouldTwinRespond("u1", { mention: MENTION, conversationId: "conv1" });
    expect(known()["inThread"]).toBe(false);
    expect(mocks.listClawMessages).not.toHaveBeenCalled();

    mocks.twinShouldLook.mockClear();
    mocks.resolveAuthForUser.mockResolvedValue({ token: "auth" });
    mocks.listClawMessages.mockResolvedValue([]);
    await shouldTwinRespond("u1", { mention: MENTION, conversationId: "conv1" });
    expect(known()["inThread"]).toBe(false);
  });

  it("keeps the recalled patterns when only the ignored-examples read fails", async () => {
    setRecall({ triage: [triageHit("t1")] });
    mocks.findMany.mockImplementation(async ({ where }: { where: Where }) => {
      if (where["shouldHaveResponded"] === true) return [{ channelType: null, triggerPreview: "c" }];
      throw new Error("db down");
    });
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(known()["patterns"]).toEqual([
      'CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (?): "c". Lean toward REPLYING to similar messages.',
      "t1",
    ]);
  });

  it("keeps the triage patterns when the broad recall fails", async () => {
    mocks.recall.mockImplementation(async (_bank: string, query: string) => {
      if (query === TRIAGE_QUERY) return [triageHit("t1")];
      throw new Error("hindsight down");
    });
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(known()["patterns"]).toEqual(["t1"]);
  });
});

describe("shouldTwinRespond: patterns", () => {
  it("recalls triage then broad with the exact bank, queries, tags, budget and token caps", async () => {
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(mocks.recall).toHaveBeenCalledWith(BANK_ID, TRIAGE_QUERY, { budget: "low", tags: [USER_TAG, TRIAGE_TAG], maxTokens: 1500 });
    expect(mocks.recall).toHaveBeenCalledWith(BANK_ID, BROAD_QUERY, { budget: "low", tags: [USER_TAG], maxTokens: 1500 });
    const queries = mocks.recall.mock.calls.map((c) => c[1]);
    expect(queries.indexOf(TRIAGE_QUERY)).toBeLessThan(queries.indexOf(BROAD_QUERY));
  });

  it("with 6+ triage hits skips the broad recall, caps the recalled ones at 6, and still appends the ignored examples", async () => {
    setRecall({
      triage: ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8"].map(triageHit),
      broad: [userHit("b1")],
    });
    setFindMany({
      corrections: [
        { channelType: "dm", triggerPreview: "c1" },
        { channelType: null, triggerPreview: "c2" },
      ],
      ignored: [1, 2, 3, 4].map((n) => ({ channelType: "channel", triggerPreview: `i${n}` })),
    });
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(mocks.recall.mock.calls.map((c) => c[1])).not.toContain(BROAD_QUERY);
    const patterns = known()["patterns"] as string[];
    expect(patterns).toEqual([
      'CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (dm): "c1". Lean toward REPLYING to similar messages.',
      'CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (?): "c2". Lean toward REPLYING to similar messages.',
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
      "t6",
      'Previously IGNORED (channel): "i1"',
      'Previously IGNORED (channel): "i2"',
      'Previously IGNORED (channel): "i3"',
      'Previously IGNORED (channel): "i4"',
    ]);
  });

  it("with fewer than 6 triage hits runs the broad recall and the cap of 6 holds across both sources", async () => {
    setRecall({
      triage: [
        triageHit("t1"),
        { text: "no-triage-tag", tags: [USER_TAG] }, // missing subsystem:triage -> filtered out
        triageHit("t2"),
        triageHit("t1"), // duplicate
        { text: "", tags: [USER_TAG, TRIAGE_TAG] }, // falsy text -> skipped
        { text: "no-tags" }, // tags undefined -> filtered out
      ],
      broad: [
        { text: "other-user", tags: ["user:u2"] }, // missing the user tag -> filtered out
        userHit("t2"), // duplicate of a triage pattern
        userHit("b1"),
        userHit("b2"),
        userHit("b3"),
        userHit("b4"), // the 6th pattern -> cap reached
        userHit("b5"), // past the cap
        userHit("b6"),
      ],
    });
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(known()["patterns"]).toEqual(["t1", "t2", "b1", "b2", "b3", "b4"]);
  });

  it("orders triage hits, then broad hits, then ignored examples, deduping across all three", async () => {
    setRecall({ triage: [triageHit("shared"), triageHit("t1")], broad: [userHit("shared"), userHit("b1")] });
    setFindMany({
      ignored: [
        { channelType: "channel", triggerPreview: "x".repeat(200) },
        { channelType: null, triggerPreview: null }, // skipped
        { channelType: null, triggerPreview: "" }, // skipped
        { channelType: "dm", triggerPreview: "last" },
      ],
    });
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(known()["patterns"]).toEqual([
      "shared",
      "t1",
      "b1",
      `Previously IGNORED (channel): "${"x".repeat(120)}"`,
      'Previously IGNORED (dm): "last"',
    ]);
  });

  it("reads the ignored examples and corrections with the exact queries", async () => {
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { userId: "u1", outcome: "ignored", triggerPreview: { not: null } },
      orderBy: { occurredAt: "desc" },
      take: 4,
      select: { channelType: true, triggerPreview: true },
    });
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { userId: "u1", shouldHaveResponded: true },
      orderBy: { occurredAt: "desc" },
      take: 4,
      select: { channelType: true, triggerPreview: true },
    });
  });

  it("formats corrections: skips empty previews, truncates to 120 chars, '?' for an unknown channel type", async () => {
    setFindMany({
      corrections: [
        { channelType: "dm", triggerPreview: "y".repeat(150) },
        { channelType: "dm", triggerPreview: null },
        { channelType: "dm", triggerPreview: "" },
        { channelType: null, triggerPreview: "ok" },
      ],
    });
    await shouldTwinRespond("u1", { mention: MENTION });
    expect(known()["patterns"]).toEqual([
      `CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (dm): "${"y".repeat(120)}". Lean toward REPLYING to similar messages.`,
      'CORRECTION — the twin previously stayed SILENT but the user DID respond themselves (?): "ok". Lean toward REPLYING to similar messages.',
    ]);
  });
});

describe("shouldTwinRespond: gate events", () => {
  it("records the gate's answer and returns its decision with the reason and preview as markers", async () => {
    const d = await shouldTwinRespond("u1", { mention: MENTION, channelName: "general", senderName: "alice", sourceMessageId: "msg1" });
    expect(d).toStrictEqual({ respond: true, confidence: 0.9, reason: marker(1), preview: marker(2) });
    expect(gateEventInput()).toStrictEqual({
      userId: "u1",
      channelName: "general",
      senderName: "alice",
      sourceMessageId: "msg1",
      decided: DECIDED,
      durationMs: expect.any(Number),
    });
  });

  it("records an unavailable gate, logs it, and fails closed", async () => {
    mocks.twinShouldLook.mockRejectedValue(new Error("boom"));
    const d = await shouldTwinRespond("u1", { mention: MENTION, channelName: "general" });
    expect(d).toBe(FAIL_CLOSED);
    expect(mocks.loggerWarn).toHaveBeenCalledWith("[twin-respond-gate] no answer — fail-closed (stay silent)", { userId: "u1", err: "boom" });
    expect(gateEventInput()).toStrictEqual({ userId: "u1", channelName: "general", error: "gate error: boom", durationMs: expect.any(Number) });
  });
});

describe("recordTwinSilence", () => {
  const decision = { respond: false, confidence: 0.3, reason: marker(1), preview: marker(2) };

  it("does nothing without a sourceMessageId", async () => {
    await recordTwinSilence("u1", { channelId: "ch1" }, decision);
    await recordTwinSilence("u1", { sourceMessageId: "", channelId: "ch1" }, decision);
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("upserts a pending 'mention' signal keyed on the trigger message", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-03-04T05:06:07.000Z");
    vi.setSystemTime(now);
    await recordTwinSilence(
      "u1",
      {
        sourceMessageId: "msg1",
        channelId: "ch1",
        channelName: "general",
        senderId: "s1",
        occurredAt: "2026-03-01T00:00:00.000Z",
      },
      decision,
    );
    const gate = { gateDecision: "ignore", gateConfidence: 0.3, gateReason: marker(1), gateAt: now };
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { userId_sourceMessageId: { userId: "u1", sourceMessageId: "msg1" } },
      create: {
        userId: "u1",
        eventType: "mention",
        outcome: "pending",
        channelId: "ch1",
        channelName: "general",
        channelType: null,
        actorId: "s1",
        sourceMessageId: "msg1",
        triggerPreview: marker(2),
        occurredAt: new Date("2026-03-01T00:00:00.000Z"),
        ...gate,
      },
      update: gate,
    });
  });

  it("nulls every absent field and stamps occurredAt with now", async () => {
    vi.useFakeTimers();
    const now = new Date("2026-03-04T05:06:07.000Z");
    vi.setSystemTime(now);
    await recordTwinSilence("u1", { sourceMessageId: "msg1" }, FAIL_CLOSED);
    expect(mocks.upsert).toHaveBeenCalledWith({
      where: { userId_sourceMessageId: { userId: "u1", sourceMessageId: "msg1" } },
      create: {
        userId: "u1",
        eventType: "mention",
        outcome: "pending",
        channelId: null,
        channelName: null,
        channelType: null,
        actorId: null,
        sourceMessageId: "msg1",
        triggerPreview: null,
        occurredAt: now,
        gateDecision: "ignore",
        gateConfidence: 0,
        gateReason: null,
        gateAt: now,
      },
      update: { gateDecision: "ignore", gateConfidence: 0, gateReason: null, gateAt: now },
    });
  });

  it("accepts a numeric occurredAt", async () => {
    await recordTwinSilence("u1", { sourceMessageId: "msg1", occurredAt: 1_700_000_000_000 }, decision);
    const create = (mocks.upsert.mock.calls[0]![0] as { create: { occurredAt: Date } }).create;
    expect(create.occurredAt).toEqual(new Date(1_700_000_000_000));
  });

  it("swallows an upsert failure and logs it", async () => {
    mocks.upsert.mockRejectedValue(new Error("db down"));
    await expect(recordTwinSilence("u1", { sourceMessageId: "msg1" }, decision)).resolves.toBeUndefined();
    expect(mocks.loggerWarn).toHaveBeenCalledWith("[twin-respond-gate] recordTwinSilence failed", { userId: "u1", err: "db down" });
  });
});
