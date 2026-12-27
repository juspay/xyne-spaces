import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigEntryIdError, configTexts, isConfigTextKey, outputTemplateFor } from "../src/agent-config-texts";
import { CONFIG_CHANGED, rememberConfigs, sealAgentConfig } from "./agent-config";
import type { NamedText } from "./device";

const id = (c: string) => `t_${c.repeat(24)}`;
const m = (c: string) => `⟦text:${id(c)}⟧`;

const stored = {
  revision: "r1",
  planMode: true,
  planModePrompt: m("a"),
  outputFormat: { type: "markdown", template: m("b") },
  skillTriggers: [
    { id: "one", toolName: "kb-search", skillSlug: "Cite", when: "after", prompt: m("c") },
    { id: "two", toolName: "spaces", skillSlug: "Cite", when: "after", prompt: "" },
  ],
};
const TEXTS: Record<string, string> = { [m("a")]: "Plan first.", [m("b")]: "# Title", [m("c")]: "Cite it.", [m("d")]: "The prompt.", [m("e")]: "A skill.", [m("f")]: "Be polite." };
const opened = <T>(value: T) => JSON.parse(JSON.stringify(value), (_k, v) => (typeof v === "string" ? (TEXTS[v] ?? v) : v)) as T;

const slotOf = (key: string) => `agents/agent-1/setting/${key}`;
/** The data plane's answer: each text under its id, and under the version it is at. */
const io = {
  open: vi.fn(async (ids: string[]): Promise<ReadonlyMap<string, string>> => new Map(ids.flatMap((i) => (TEXTS[`⟦text:${i}⟧`] ? [[i, TEXTS[`⟦text:${i}⟧`]!], [`${i}@3`, TEXTS[`⟦text:${i}⟧`]!]] as Array<[string, string]> : [])))),
  seal: vi.fn(async (key: string, text: string, slot: string) => ({ sealed: `${key}=${text}`, slot })),
  signDelete: vi.fn(async (texts: NamedText[]) => ({ texts, deviceSignature: "a.b.c" })),
};
rememberConfigs([{ id: "agent-1", slug: "helper", config: stored }]);
const save = (next: Record<string, unknown>, now: unknown = stored, slug = "helper") => sealAgentConfig(slug, next, now, io);
const nothingSigned = () => {
  expect(io.seal).not.toHaveBeenCalled();
  expect(io.signDelete).not.toHaveBeenCalled();
};
beforeEach(() => vi.clearAllMocks());

describe("configTexts", () => {
  it("names each text of a config once, by key", () => {
    expect(configTexts({ ...stored, designSystem: m("d"), verifyResponseCriteria: m("e") }).map((t) => t.key)).toEqual(["planModePrompt", "designSystem", "verifyResponseCriteria", "outputFormat.template", "trigger.one"]);
    expect(configTexts({ promptInjections: [{ id: "r", label: "", content: "Be brief.", enabled: true }, { id: "s", label: "Tone", content: "", enabled: false }] }).map((t) => t.key)).toEqual(["reminder.r.content", "reminder.s.label"]);
    expect(configTexts({ outputFormat: { type: "json", template: "{{title}}" } })).toEqual([]);
    for (const none of [undefined, null, "x", [], {}]) expect(configTexts(none)).toEqual([]);
  });

  it("refuses an entry with a text and no id of its own", () => {
    const t = { toolName: "x", prompt: "p" };
    for (const list of [[t], [{ ...t, id: "a/b" }], [{ ...t, id: "a" }, { ...t, id: "a" }]]) expect(() => configTexts({ skillTriggers: list })).toThrow(ConfigEntryIdError);
  });

  it("knows its keys", () => {
    for (const key of ["planModePrompt", "verifyResponseCriteria", "designSystem", "outputFormat.template", "trigger.one", "reminder.r-1.content", "reminder.r-1.label"]) expect(isConfigTextKey(key)).toBe(true);
    for (const key of ["model", "trigger.", "trigger.a/b", "trigger.a.b", "reminder.r-1", "reminder.r-1xlabel", "outputFormat", "toString"]) expect(isConfigTextKey(key)).toBe(false);
  });
});

describe("outputTemplateFor", () => {
  it("gives a format its own stored template, never the other's", () => {
    expect(outputTemplateFor(stored, "markdown")).toBe(m("b"));
    expect(outputTemplateFor(stored, "json")).toBe("");
    expect(outputTemplateFor({}, "json")).toBe("");
  });
});

describe("sealAgentConfig", () => {
  it("sends the stored markers back and signs nothing when only a switch changed", async () => {
    expect(await save({ ...opened(stored), planTracking: false })).toEqual({ config: { ...stored, planTracking: false } });
    nothingSigned();
  });

  it("seals a changed text and a new one, and signs for the removed ones by kind, slot and version", async () => {
    const page = opened(stored);
    const next = { revision: "r1", planModePrompt: "Plan twice.", skillTriggers: [page.skillTriggers[1], { toolName: "gmail", skillSlug: "Mail", when: "after", prompt: "Be polite." }] };
    const { config, textDelete } = await save(next);
    expect(config["planModePrompt"]).toEqual({ sealed: "planModePrompt=Plan twice.", slot: slotOf("planModePrompt") });
    const [, added] = config["skillTriggers"] as Array<{ id: string; prompt: unknown }>;
    expect(added!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(added!.prompt).toEqual({ sealed: `trigger.${added!.id}=Be polite.`, slot: slotOf(`trigger.${added!.id}`) });
    expect(textDelete).toEqual({
      texts: [
        { id: id("b"), kind: "agent-setting", slot: slotOf("outputFormat.template"), version: 3 },
        { id: id("c"), kind: "agent-setting", slot: slotOf("trigger.one"), version: 3 },
      ],
      deviceSignature: "a.b.c",
    });
    expect(next.skillTriggers[1]).not.toHaveProperty("id");
  });

  it("signs only what the person changed, whatever else the server's reply holds", async () => {
    const now = {
      ...stored,
      designSystem: m("d"), // the agent's prompt, say
      verifyResponseCriteria: m("e"), // a skill
      skillTriggers: [...stored.skillTriggers, { id: "three", toolName: "gmail", skillSlug: "Mail", when: "after", prompt: m("f") }],
    };
    const { config, textDelete } = await save({ ...opened(stored), planModePrompt: "Plan twice." }, now);
    expect(textDelete).toBeUndefined();
    expect(io.signDelete).not.toHaveBeenCalled();
    expect(io.seal.mock.calls.map(([key]) => key)).toEqual(["planModePrompt"]);
    expect(config).toEqual({ ...stored, planModePrompt: expect.anything() });
    // The first copy of a state counts: a later one with other texts changes nothing.
    rememberConfigs({ data: { id: "agent-2", slug: "helper", config: now } });
    expect((await save(opened(stored))).config).toEqual(stored);
    expect(io.signDelete).not.toHaveBeenCalled();
  });

  it("refuses a page made on an older config, or one this browser never loaded", async () => {
    await expect(save({ ...opened(stored), planModePrompt: "Plan twice." }, { ...stored, revision: "r2" })).rejects.toThrow(CONFIG_CHANGED);
    await expect(save({ ...stored, revision: "r9" }, { ...stored, revision: "r9" })).rejects.toThrow(CONFIG_CHANGED);
    await expect(save(stored, stored, "other")).rejects.toThrow(CONFIG_CHANGED);
    nothingSigned();
  });

  it("sends a marker the browser could not open back as it is, and never signs for one", async () => {
    io.open.mockResolvedValue(new Map());
    expect((await save(stored)).config).toEqual(stored);
    const { planModePrompt: _gone, ...rest } = stored;
    expect(await save(rest)).toEqual({ config: rest });
    nothingSigned();
    io.open.mockReset();
  });

  it("refuses words beside a marker, a marker in another setting and a text that is too long, before anything is sealed", async () => {
    const next = { ...opened(stored), verifyResponseCriteria: "New words." };
    await expect(save({ ...next, planModePrompt: `${m("a")} and more` })).rejects.toThrow(/Approve this browser first/);
    await expect(save({ ...next, outputFormat: { type: "json", schema: {}, template: m("b") } })).rejects.toThrow(/another setting/);
    await expect(save({ ...next, designSystem: "x".repeat(32_001) })).rejects.toThrow("This text is too long: 32,001 characters, at most 32,000.");
    await expect(save({ ...next, outputFormat: { type: "markdown", template: "x".repeat(16_385) } })).rejects.toThrow(/at most 16,384/);
    nothingSigned();
  });
});
