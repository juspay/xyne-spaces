import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ principal: undefined as unknown, sealHeld: vi.fn(), sealHeldJson: vi.fn(), openForBrowser: vi.fn(), mint: vi.fn(), askTwinGate: vi.fn() }));
vi.mock("./data-plane.js", async (orig) => ({
  ...(await orig<typeof import("./data-plane.js")>()),
  sealHeld: m.sealHeld,
  sealHeldJson: m.sealHeldJson,
  openForBrowser: m.openForBrowser,
  askTwinGate: m.askTwinGate,
}));
vi.mock("./encryption-scope-token.js", async (orig) => ({ ...(await orig<typeof import("./encryption-scope-token.js")>()), runEncryptionScopeToken: m.mint }));
vi.mock("./users-jit.js", async (orig) => ({ ...(await orig<typeof import("./users-jit.js")>()), resolveCanonicalUserIdOrSelf: async (id: string) => `canonical-${id}` }));
vi.mock("../acl/principal.js", async (orig) => ({ ...(await orig<typeof import("../acl/principal.js")>()), currentPrincipal: () => m.principal }));

const { openTwinRefs, sealTwinJson, sealTwinTextOnce, sealTwinTexts, twinShouldLook } = await import("./twin-texts.js");
const { sealedColumnViolations } = await import("../db.js");

const REF = `r_${"a".repeat(24)}`;
const MARKER = `⟦ref:${REF}⟧`;
const person = { kind: "user", userId: "u1", ids: ["u1"], orgId: "org1" } as never;
const owner = { orgId: "org1", userId: "canonical-u1", conversationId: "twin-memory" };

beforeEach(() => {
  vi.resetAllMocks();
  m.principal = person;
});

describe("twin texts", () => {
  it("are sealed for the acting person, under the twin's own conversation id", async () => {
    m.sealHeld.mockResolvedValue([MARKER]);
    m.sealHeldJson.mockResolvedValue({ sealedJson: MARKER });
    expect(await sealTwinTexts(["Likes tea"])).toEqual([MARKER]);
    expect(await sealTwinJson({ a: 1 })).toEqual({ sealedJson: MARKER });
    expect(m.sealHeld).toHaveBeenCalledWith(owner, ["Likes tea"], "held");
    expect(m.sealHeldJson).toHaveBeenCalledWith(owner, { a: 1 }, "held");
  });

  it("aren't sealed without a person in an org", async () => {
    m.principal = undefined;
    await expect(sealTwinTexts(["Likes tea"])).rejects.toThrow("no person in an org");
    expect(m.sealHeld).not.toHaveBeenCalled();
  });

  it("are sealed once, and left out when that fails", async () => {
    m.sealHeld.mockResolvedValue([MARKER]);
    expect(await sealTwinTextOnce(MARKER, "Lunch?")).toBe(MARKER);
    expect(m.sealHeld).not.toHaveBeenCalled();
    expect(await sealTwinTextOnce("Lunch?", "Lunch?")).toBe(MARKER);
    expect(await sealTwinTextOnce(null, "Lunch?")).toBe(MARKER);
    m.sealHeld.mockRejectedValue(new Error("down"));
    expect(await sealTwinTextOnce(null, "Lunch?")).toBeNull();
  });

  it("of a gate check are sealed for the acting person too", async () => {
    const mention = { content: "sealed", note: "signed" };
    await twinShouldLook(mention, { patterns: [], inThread: false });
    expect(m.askTwinGate).toHaveBeenCalledWith(owner, mention, { patterns: [], inThread: false });
  });

  it("are opened under the same owner they were sealed for", async () => {
    m.mint.mockReturnValue("token");
    m.openForBrowser.mockResolvedValue({ items: {} });
    const key = { id: "k", publicKey: "p" };
    expect(await openTwinRefs(person, [REF], key, "sig")).toEqual({ items: {} });
    expect(m.mint).toHaveBeenCalledWith(expect.objectContaining(owner));
    expect(m.openForBrowser).toHaveBeenCalledWith("token", [REF], key, "sig");
  });
});

describe("the twin's stored columns", () => {
  const refused = (model: string, data: Record<string, unknown>) => sealedColumnViolations(model, "create", { data }).map((v) => v.field);

  it("take markers only", () => {
    expect(refused("UserMemoryCandidate", { text: MARKER, editedText: null })).toEqual([]);
    expect(refused("UserMemoryCandidate", { text: "Likes tea", editedText: "Likes coffee" })).toEqual(["text", "editedText"]);
    expect(refused("DigitalTwinPipelineEvent", { records: { sealedJson: MARKER }, trace: { sealedJson: MARKER } })).toEqual([]);
    expect(refused("DigitalTwinPipelineEvent", { records: [{ textPreview: "hi" }], trace: { kind: "gate", incoming: "hi" } })).toEqual(["records", "trace"]);
  });

  it("take markers only for a mention's preview and reason, which can still be filtered by presence", () => {
    expect(refused("TwinBehaviorSignal", { triggerPreview: MARKER, gateReason: null })).toEqual([]);
    expect(refused("TwinBehaviorSignal", { triggerPreview: "Lunch?", gateReason: "Asks you" })).toEqual(["triggerPreview", "gateReason"]);
    expect(sealedColumnViolations("TwinBehaviorSignal", "findMany", { where: { triggerPreview: { not: null } } })).toEqual([]);
  });

  it("let a trace say its kind, attempt and decision", () => {
    const facts = { kind: "gate", respond: true, confidence: 0.4, decisionSource: "fail-closed", running: false, attempt: 1, maxAttempts: 3 };
    expect(refused("DigitalTwinPipelineEvent", { trace: { ...facts, sealedJson: MARKER } })).toEqual([]);
    expect(refused("DigitalTwinPipelineEvent", { trace: { ...facts, decisionSource: "Because they asked" } })).toEqual(["trace"]);
  });

  it("take a known error only", () => {
    for (const error of [null, "bad-json", "llm-http-429", "1 persona file failed to compile", "The run failed"]) {
      expect(refused("DigitalTwinPipelineEvent", { error })).toEqual([]);
    }
    for (const error of ["fetch failed", "bad-json: Sure, lunch", "llm-http-4290"]) {
      expect(refused("DigitalTwinPipelineEvent", { error })).toEqual(["error"]);
    }
  });

  it("can still be counted by whether a text was edited", () => {
    expect(sealedColumnViolations("UserMemoryCandidate", "count", { where: { editedText: null } })).toEqual([]);
    expect(sealedColumnViolations("UserMemoryCandidate", "count", { where: { NOT: { editedText: null } } })).toEqual([]);
  });
});
