import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigEntryIdError, configTexts, emptyConfigTexts, isConfigTextKey, outputTemplateFor } from "../src/agent-config-texts";
import { CONFIG_CHANGED, configWithSubagent, loadedAfterSave, rememberConfigs, restoredText, saveAgent, sealAgentConfig, sealAgentSave, withTextKeys } from "./agent-config";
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
const TEXTS: Record<string, string> = { [m("a")]: "Plan first.", [m("b")]: "# Title", [m("c")]: "Cite it.", [m("d")]: "The prompt.", [m("e")]: "A skill.", [m("f")]: "Be polite.", [m("9")]: "Help." };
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

  it("names the empty ones apart, and skips a list entry without an id", () => {
    const triggers = [{ id: "one", prompt: "" }, { id: "two", prompt: m("c") }, { prompt: "" }, { id: "three" }];
    expect(emptyConfigTexts({ planModePrompt: "", designSystem: m("d"), outputFormat: { type: "markdown", template: "" }, skillTriggers: triggers }).map((t) => t.key)).toEqual(["planModePrompt", "outputFormat.template", "trigger.one"]);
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
  });

  it("refuses a state it was given twice with another id or other texts, and takes one that only has a newer routing card", async () => {
    const reply = (revision: string, id: string, config: object = {}) => rememberConfigs({ data: { id, slug: "twice", config: { ...stored, revision, ...config } } });
    const next = (revision: string) => ({ ...opened(stored), revision, planModePrompt: "Plan twice." });
    const saved = (revision: string) => save(next(revision), { ...stored, revision }, "twice");
    for (const [revision, second] of [["id", ["agent-2"]], ["other", ["agent-1", { planModePrompt: m("d") }]], ["more", ["agent-1", { designSystem: m("d") }]], ["fewer", ["agent-1", { skillTriggers: [] }]]] as const) {
      reply(revision, "agent-1");
      reply(revision, ...(second as [string, object?]));
      reply(revision, "agent-1");
      await expect(saved(revision)).rejects.toThrow(CONFIG_CHANGED);
    }
    nothingSigned();
    reply("card", "agent-1");
    reply("card", "agent-1", { proactivity: { generated: { text: "Answers.", generatedAt: "now" } }, planMode: false });
    expect((await saved("card")).config["planModePrompt"]).toMatchObject({ slot: slotOf("planModePrompt") });
  });

  it("refuses a state it was given twice with the same markers under other keys", async () => {
    const [one, two] = stored.skillTriggers;
    for (const [revision, change] of [["renamed", { skillTriggers: [{ ...one, id: "uno" }, two] }], ["typed", { outputFormat: { type: "json", template: m("b") } }]] as const) {
      for (const config of [stored, { ...stored, ...change }]) rememberConfigs({ id: "agent-1", slug: "keys", config: { ...config, revision } });
      await expect(save({ ...opened(stored), revision, planModePrompt: "Plan twice." }, { ...stored, revision }, "keys")).rejects.toThrow(CONFIG_CHANGED);
    }
    nothingSigned();
  });

  it("refuses a config that came with a marker outside its texts, whatever the page sends", async () => {
    rememberConfigs({ id: "agent-1", slug: "odd", config: { ...stored, model: m("d") } });
    await expect(save({ ...opened(stored), model: "x" }, stored, "odd")).rejects.toThrow(/another setting/);
    nothingSigned();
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

describe("sealAgentSave", () => {
  const loaded = { id: "agent-1", systemPrompt: "Help.", activePromptVersion: 3 };
  const now = { id: "agent-1", systemPrompt: m("9"), activePromptVersion: 3, config: stored };
  const read = vi.fn(async () => now);
  const sealPrompt = vi.fn(async (text: string, slot: string, base: number | null) => ({ sealed: text, slot, base }));
  const saveAgent = (payload: { name?: string; systemPrompt?: string; config?: Record<string, unknown> }, from: typeof loaded | undefined = loaded) => sealAgentSave("helper", payload, from, read, { ...io, sealPrompt });
  beforeEach(() => read.mockResolvedValue(now));

  it("sends no prompt when it is the one the page loaded", async () => {
    expect(await saveAgent({ name: "New", systemPrompt: " Help.\n" })).toEqual({ name: "New" });
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValue({ ...now, activePromptVersion: 4 });
    expect(await saveAgent({ systemPrompt: "Help.", config: { ...opened(stored), planTracking: false } })).toEqual({ config: { ...stored, planTracking: false } });
    expect(sealPrompt).not.toHaveBeenCalled();
  });

  it("seals a changed prompt for the page's agent while the loaded version is the active one", async () => {
    expect(await saveAgent({ systemPrompt: "Help more." })).toEqual({ systemPrompt: { sealed: "Help more.", slot: "agents/agent-1/prompt", base: 3 } });
  });

  it("seals on no version when the page loaded no prompt, and refuses when the active text isn't the loaded one", async () => {
    const none = { id: "agent-1", systemPrompt: "", activePromptVersion: null };
    read.mockResolvedValue({ ...now, ...none } as never);
    expect(await saveAgent({ systemPrompt: "Help." }, none as never)).toEqual({ systemPrompt: { sealed: "Help.", slot: "agents/agent-1/prompt", base: null } });
    read.mockResolvedValue({ ...now, systemPrompt: m("d") });
    await expect(saveAgent({ systemPrompt: "Help more." })).rejects.toThrow(CONFIG_CHANGED);
    expect(sealPrompt).toHaveBeenCalledTimes(1);
  });

  it("refuses it when another version is active, for another agent, and without the agent the page loaded", async () => {
    const config = { ...opened(stored), planModePrompt: "Plan twice." };
    for (const other of [{ activePromptVersion: 4 }, { id: "agent-2" }]) {
      read.mockResolvedValue({ ...now, ...other });
      await expect(saveAgent({ systemPrompt: "Help more.", config })).rejects.toThrow(CONFIG_CHANGED);
    }
    read.mockResolvedValue(now);
    await expect(sealAgentSave("helper", { systemPrompt: "Help more." }, undefined, read, { ...io, sealPrompt })).rejects.toThrow(CONFIG_CHANGED);
    nothingSigned();
  });

  it("seals neither when the settings changed", async () => {
    read.mockResolvedValue({ ...now, config: { ...stored, revision: "r2" } });
    await expect(saveAgent({ systemPrompt: "Help more.", config: opened(stored) })).rejects.toThrow(CONFIG_CHANGED);
    expect(sealPrompt).not.toHaveBeenCalled();
    nothingSigned();
  });
});

describe("saveAgent", () => {
  const read = async () => ({ id: "agent-1", config: stored });
  const next = { ...opened(stored), planTracking: false, promptInjections: [{ label: "", content: "Be brief.", enabled: true }] };
  /** Saves `next`; the reply is what was sent, stored at r2 and opened, with `change` made to it. */
  const saved = (change: (config: Record<string, unknown>) => Record<string, unknown>) =>
    saveAgent<{ config: Record<string, unknown> }, { name: string; config: Record<string, unknown> }>("helper", { config: next }, undefined, {
      ...io,
      sealPrompt: vi.fn(),
      read,
      put: async (body) => {
        const sent = JSON.parse(JSON.stringify((body as { config: unknown }).config), (_k, v) => (v?.sealed ? v.sealed.replace(/^[^=]*=/, "") : v)) as Record<string, unknown>;
        return { name: "Now", config: change({ ...opened(sent), revision: "r2" }) };
      },
    });

  it("goes on from the reply when it holds the settings sent, its new entries named and its routing card newer", async () => {
    const { config } = await saved((c) => ({ ...c, proactivity: { generated: { text: "Card." } } }));
    expect(config).toMatchObject({ revision: "r2", planTracking: false, promptInjections: [{ id: expect.any(String), content: "Be brief." }] });
  });

  it("goes on from the reply of the built-in agent, which keeps model settings only", async () => {
    rememberConfigs({ id: "agent-1", slug: "brain-builder", config: stored });
    const config = { revision: "r2", modelSettings: { maxTokens: 16384 } };
    const reply = { name: "Brain", config };
    expect(await saveAgent("brain-builder", { config: next }, undefined, { ...io, sealPrompt: vi.fn(), read, put: async () => reply })).toBe(reply);
  });

  it("goes on from the reply when a text this browser couldn't open came back opened, but not when it is another one", async () => {
    const page = { ...stored, planTracking: false };
    const reply = async (planModePrompt: string, revision: string) => {
      io.open.mockResolvedValueOnce(new Map());
      return saveAgent<{ config: Record<string, unknown> }, { config: Record<string, unknown> }>("helper", { config: page }, undefined, { ...io, sealPrompt: vi.fn(), read, put: async (body) => {
        const config: Record<string, unknown> = { ...(body as { config: Record<string, unknown> }).config, planModePrompt, revision };
        rememberConfigs({ id: "agent-1", slug: "helper", config });
        return { config: opened(config) };
      } });
    };
    expect((await reply(m("a"), "s2")).config).toMatchObject({ revision: "s2", planModePrompt: "Plan first." });
    expect((await reply(m("e"), "s3")).config).toEqual(page);
  });

  it("throws when some texts weren't saved, and saves again from the same page", async () => {
    const page = { ...opened(stored), planTracking: false, verifyResponseCriteria: "Cite." };
    const half = { ...stored, planTracking: false, verifyResponseCriteria: "", revision: "h2" };
    rememberConfigs({ id: "agent-1", slug: "helper", config: half });
    let now: Record<string, unknown> = stored;
    const sent: Array<Record<string, unknown>> = [];
    const again = () => saveAgent<{ config: Record<string, unknown> }, { config: Record<string, unknown>; textsNotSaved?: string }>("helper", { config: page }, undefined, {
      ...io, sealPrompt: vi.fn(), read: async () => ({ id: "agent-1", config: now }),
      put: async (body) => (sent.push((body as { config: Record<string, unknown> }).config), (now = half), { config: opened(half), textsNotSaved: "Save again." }),
    });
    await expect(again()).rejects.toThrow("Save again.");
    await expect(again()).rejects.toThrow("Save again.");
    expect(sent[1]).toMatchObject({ revision: "h2", planModePrompt: m("a"), verifyResponseCriteria: { sealed: "verifyResponseCriteria=Cite.", slot: slotOf("verifyResponseCriteria") } });
    now = { ...half, revision: "h3" };
    await expect(again()).rejects.toThrow(CONFIG_CHANGED);
  });

  it("doesn't save again over settings the page never sent", async () => {
    const page = { ...opened(stored), revision: "k1" };
    for (const config of [{ ...stored, revision: "k1" }, { ...stored, revision: "k2", provider: "claude" }]) rememberConfigs({ id: "agent-1", slug: "helper", config });
    let now = "k1";
    const again = () => saveAgent("helper", { config: page }, undefined, { ...io, sealPrompt: vi.fn(), read: async () => ({ id: "agent-1", config: { ...stored, revision: now } }), put: async () => ((now = "k2"), { config: { ...page, revision: "k2", provider: "claude" }, textsNotSaved: "Save again." }) });
    await expect(again()).rejects.toThrow("Save again.");
    await expect(again()).rejects.toThrow(CONFIG_CHANGED);
  });

  it("keeps what it sent, at its own revision, when the reply holds another setting or text", async () => {
    for (const other of [{ planTracking: true }, { planModePrompt: "Skip the plan." }, { model: "x" }, { skillTriggers: [] }]) {
      expect(await saved((c) => ({ ...c, ...other }))).toMatchObject({ name: "Now", config: { ...next, revision: "r1" } });
    }
  });
});

describe("restoring a prompt version", () => {
  const row = (version: number, at: number) => ({ version, systemPrompt: `⟦text:${id("d")}@${at}⟧` });

  it("signs for the text the row came with, at the row's version", () => {
    const [shown] = withTextKeys([row(2, 2)]);
    expect(restoredText({ ...shown!, systemPrompt: "Help." })).toEqual({ id: id("d"), version: 2 });
    expect(() => restoredText(withTextKeys([row(2, 3)])[0]!)).toThrow(CONFIG_CHANGED);
  });

  it("takes no key but the row's own", () => {
    expect(restoredText(withTextKeys([{ version: 2, systemPrompt: "Help.", textKey: `${id("d")}@2` }])[0]!)).toBeUndefined();
  });
});

describe("what a page goes on from", () => {
  it("keeps the prompt it loaded when its save brought back another one", () => {
    const loaded = { id: "agent-1", systemPrompt: "Help.", activePromptVersion: 3 };
    const saved = { id: "agent-1", name: "New", systemPrompt: "Help more.", activePromptVersion: 4 };
    expect(loadedAfterSave(saved, loaded, "Help more. ")).toBe(saved);
    expect(loadedAfterSave(saved, loaded, "Help.")).toEqual({ ...loaded, name: "New" });
  });

  it("takes over a newly enabled subagent only when nothing else changed", () => {
    const loaded = { ...stored, tools: { subagents: ["a"], direct: ["x"] }, proactivity: { description: "Mine", generated: { text: "old" } } };
    const now = { tools: { direct: ["x"], subagents: ["a", "b"] }, ...stored, revision: "r2", proactivity: { generated: { text: "new" }, description: "Mine" } };
    now.tools = { direct: ["x"], subagents: ["a", "b"] };
    expect(configWithSubagent(loaded, now, "b")).toBe(now);
    expect(configWithSubagent(stored, { ...stored, revision: "r2", tools: { subagents: ["b"] } }, "b")).toHaveProperty("revision", "r2");
    for (const other of [{ planMode: false }, { tools: { direct: [], subagents: ["a", "b"] } }, { proactivity: { description: "Theirs" } }]) expect(configWithSubagent(loaded, { ...now, ...other }, "b")).toBe(loaded);
  });
});
