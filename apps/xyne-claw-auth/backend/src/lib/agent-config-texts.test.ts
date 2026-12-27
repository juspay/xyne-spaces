import { beforeEach, describe, expect, it, vi } from "vitest";

const plane = vi.hoisted(() => {
  class DataPlaneError extends Error {
    constructor(
      readonly status: number,
      message: string,
      readonly reason?: string,
    ) {
      super(message);
      this.name = "DataPlaneError";
    }
  }
  return { DataPlaneError, storeText: vi.fn(), copyStoredText: vi.fn(), deleteTexts: vi.fn(), TEXT_AGENT: "agent" };
});
vi.mock("./data-plane.js", () => plane);

const { copyConfigTexts, deleteRemovedTexts, planConfigTexts, seedConfigTexts, storeConfigTexts, withoutTexts, withText } = await import("./agent-config-texts.js");
const { sealedColumnViolations } = await import("../db.js");
const { badRequest } = await import("./http.js");

const id = (c: string) => `t_${c.repeat(24)}`;
const m = (c: string) => `⟦text:${id(c)}⟧`;
const put = (c: string) => ({ marker: m(c) });
const agent = { id: "agent-1", orgId: "org-1" };
const actor = { orgId: "org-1", userId: "user-1" };
const trigger = (prompt: unknown, entry = "one") => ({ id: entry, toolName: "kb-search", skillSlug: "Cite", when: "after", prompt });
const stored = { planModePrompt: m("a"), skillTriggers: [trigger(m("b"))], suggestGoal: true };

/** What a route takes from a browser: a sealed box, never a string. */
const box = { box: "sealed" };
const sourceOf = (value: unknown) => {
  if (typeof value === "string") throw badRequest("Seal this text in the browser", "seal-in-browser");
  return { source: { box: value, deviceSignature: "s" } as never, base: 3 };
};
const statusOf = (config: Record<string, unknown>): number | undefined => {
  try {
    planConfigTexts(stored, config, sourceOf);
    return undefined;
  } catch (err) {
    return (err as { status: number }).status;
  }
};

beforeEach(() => {
  vi.resetAllMocks();
  plane.deleteTexts.mockResolvedValue(0);
});

describe("planConfigTexts", () => {
  it("keeps the texts whose markers came back, whatever else changed", () => {
    expect(planConfigTexts(stored, { ...stored, suggestGoal: false }, sourceOf)).toEqual({ config: { ...stored, suggestGoal: false }, puts: [], removed: [] });
  });

  it("takes a marker only at the key where this agent has it", () => {
    for (const config of [
      { ...stored, planModePrompt: m("f") },
      { ...stored, planModePrompt: m("b") },
      { ...stored, planModePrompt: `⟦text:${id("a")}@1⟧` },
      { ...stored, skillTriggers: [trigger(m("b"), "two")] },
      { ...stored, designSystem: m("a") },
    ]) {
      expect(statusOf(config)).toBe(409);
    }
    expect(statusOf({ ...stored, sandboxRepo: m("a") })).toBe(400);
    expect(statusOf({ ...stored, outputFormat: { type: "json", schema: {}, template: `x ${m("a")}` } })).toBe(400);
  });

  it("never puts readable text in a text's place", () => {
    for (const config of [{ planModePrompt: "Plan." }, { designSystem: "Blue." }, { outputFormat: { type: "markdown", template: "# T" } }, { skillTriggers: [trigger("Cite.")] }]) {
      expect(statusOf(config)).toBe(400);
    }
    expect(statusOf({ outputFormat: { type: "json", schema: {}, template: "{{t}}" } })).toBeUndefined();
  });

  it("names an entry without an id and refuses two with one id", () => {
    const plan = planConfigTexts(null, { skillTriggers: [{ ...trigger(box), id: undefined }] }, sourceOf);
    expect(plan.puts[0]!.key).toMatch(/^trigger\.[0-9a-f]{16}$/);
    expect(statusOf({ skillTriggers: [trigger(box), trigger(box)] })).toBe(400);
  });
});

describe("saving", () => {
  it("stores a changed text under its key and deletes the removed ones", async () => {
    plane.storeText.mockResolvedValueOnce(put("a"));
    const plan = planConfigTexts(stored, { planModePrompt: box }, sourceOf);
    // A changed text keeps its marker until it is stored.
    expect(plan.config).toEqual({ planModePrompt: m("a") });
    await storeConfigTexts(actor, agent, plan);
    expect(plane.storeText).toHaveBeenCalledWith(actor, "agent-setting", { orgId: "org-1", agentId: "agent-1", key: "planModePrompt" }, { box, deviceSignature: "s" }, { base: 3 });
    expect(plan.config).toEqual({ planModePrompt: m("a") });
    const signed = { texts: [{ id: id("b"), kind: "agent-setting", slot: "agents/agent-1/setting/trigger.one", version: 1 }], deviceSignature: "a.b.c" };
    await deleteRemovedTexts(actor, plan, signed);
    expect(plane.deleteTexts).toHaveBeenCalledWith(actor, [id("b")], signed);
  });

  it("says which text is too long, and that the settings changed", async () => {
    const save = (config: Record<string, unknown>) => storeConfigTexts(actor, agent, planConfigTexts(stored, config, sourceOf));
    plane.storeText.mockRejectedValue(new plane.DataPlaneError(413, "refused", "text-too-long"));
    await expect(save({ outputFormat: { type: "markdown", template: box } })).rejects.toMatchObject({ status: 400, message: "outputFormat.template is too large (max 16KB)" });
    await expect(save({ designSystem: box })).rejects.toMatchObject({ status: 400, message: "designSystem must be at most 32,000 characters" });
    plane.storeText.mockRejectedValue(new plane.DataPlaneError(409, "refused", "text-changed"));
    await expect(save({ planModePrompt: box })).rejects.toMatchObject({ status: 409, code: "text-changed" });
  });

  it("stands when a removed text could not be deleted", async () => {
    plane.deleteTexts.mockRejectedValueOnce(new Error("down"));
    await expect(deleteRemovedTexts(actor, { config: {}, puts: [], removed: [id("b")] })).resolves.toBeUndefined();
  });
});

describe("copies and seeds", () => {
  it("gives another org's agent copies, going on where an earlier one stopped", async () => {
    const from = { ...agent, config: stored };
    const copy = { id: "agent-2", orgId: "org-2" };
    expect(withoutTexts(stored)).toEqual({ ...stored, planModePrompt: "", skillTriggers: [trigger("")] });
    let config = withoutTexts(stored);
    const add = async (key: string, marker: string) => void (config = withText(config, key, marker));
    plane.copyStoredText.mockResolvedValueOnce(put("d")).mockRejectedValueOnce(new Error("down"));
    await expect(copyConfigTexts(from, { ...copy, config }, add)).rejects.toThrow("down");
    plane.copyStoredText.mockResolvedValueOnce(put("e"));
    expect(config).toEqual({ ...stored, planModePrompt: m("d"), skillTriggers: [trigger("")] });
    // What its admins changed meanwhile stays, and a setting they removed gets no text.
    config = { ...config, planMode: false, provider: "claude" };
    await copyConfigTexts(from, { ...copy, config }, add);
    expect(config).toEqual({ ...stored, planMode: false, provider: "claude", planModePrompt: m("d"), skillTriggers: [trigger(m("e"))] });
    const calls = plane.copyStoredText.mock.calls.length;
    await copyConfigTexts(from, { ...copy, config: { skillTriggers: [] } }, add);
    expect(plane.copyStoredText).toHaveBeenCalledTimes(calls);
    expect(withText({ planModePrompt: m("a") }, "planModePrompt", m("b"))).toEqual({ planModePrompt: m("a") });
    expect(plane.copyStoredText).toHaveBeenLastCalledWith("agent-setting", { orgId: "org-1", agentId: "agent-1", key: "trigger.one" }, { orgId: "org-2", agentId: "agent-2", key: "trigger.one" }, "provision");
  });

  it("seeds a config's texts and keeps one a person changed", async () => {
    const keep = (_what: string, p: Promise<unknown>) => p.catch(() => undefined) as never;
    plane.storeText.mockResolvedValueOnce(put("c")).mockRejectedValueOnce(new Error("a person's"));
    const config = { planModePrompt: "Plan.", skillTriggers: [trigger("Cite.")] };
    expect(await seedConfigTexts({ ...agent, config: { skillTriggers: [trigger(m("b"))] } }, config, keep)).toEqual({ planModePrompt: m("c"), skillTriggers: [trigger(m("b"))] });
    expect(plane.storeText.mock.calls.map((c) => c[4])).toEqual([{ ifChanged: false }, { ifChanged: true }]);
  });
});

describe("the stored columns", () => {
  const refused = (model: string, data: Record<string, unknown>, op = "update") => sealedColumnViolations(model, op, { data }).map((v) => v.field);

  it("take an agent's config with markers for its texts only", () => {
    for (const config of [stored, withoutTexts(stored), {}, { planMode: true, outputFormat: { type: "json", schema: {}, template: "{{t}}" } }]) expect(refused("Agent", { config })).toEqual([]);
    for (const config of [{ ...stored, planModePrompt: "Plan." }, { designSystem: "Blue." }, { outputFormat: { type: "markdown", template: "# T" } }, { skillTriggers: [trigger("Cite.")] }, { skillTriggers: [{ ...trigger(m("b")), id: undefined }] }]) {
      expect(refused("Agent", { config })).toEqual(["config"]);
      expect(refused("Agent", { config }, "create")).toEqual(["config"]);
      expect(refused("Agent", { config: { set: config } }, "updateMany")).toEqual(["config"]);
    }
  });

  it("take markers for design system texts and review notes", () => {
    expect(refused("DesignSystem", { designMd: m("a"), tokensCss: "" }, "create")).toEqual([]);
    expect(refused("DesignSystem", { designMd: "# Acme", tokensCss: ":root{}" }, "create")).toEqual(["designMd", "tokensCss"]);
    expect(refused("CustomConnector", { reviewNote: null })).toEqual([]);
    expect(refused("CustomConnector", { reviewNote: "Not yet" })).toEqual(["reviewNote"]);
  });
});
