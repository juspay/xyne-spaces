import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigEntryIdError, configTexts, isConfigTextKey } from "../src/agent-config-texts";
import { sealAgentConfig } from "./agent-config";

const id = (c: string) => `t_${c.repeat(24)}`;
const m = (c: string) => `⟦text:${id(c)}⟧`;

const stored = {
  planMode: true,
  planModePrompt: m("a"),
  outputFormat: { type: "markdown", template: m("b") },
  skillTriggers: [
    { id: "one", toolName: "kb-search", skillSlug: "Cite", when: "after", prompt: m("c") },
    { id: "two", toolName: "spaces", skillSlug: "Cite", when: "after", prompt: "" },
  ],
};
const TEXTS: Record<string, string> = { [m("a")]: "Plan first.", [m("b")]: "# Title", [m("c")]: "Cite it." };
const opened = <T>(value: T) => JSON.parse(JSON.stringify(value), (_k, v) => (typeof v === "string" ? (TEXTS[v] ?? v) : v)) as T;

const io = {
  open: vi.fn(async (v: Record<string, string>) => opened(v)),
  seal: vi.fn(async (key: string, text: string) => ({ sealed: `${key}=${text}` })),
  signDelete: vi.fn(async (ids: string[]) => `signed:${ids.join(",")}`),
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

describe("sealAgentConfig", () => {
  it("sends the stored markers back when only a switch changed", async () => {
    const out = await sealAgentConfig({ ...opened(stored), planTracking: false }, stored, io);
    expect(out).toEqual({ config: { ...stored, planTracking: false } });
    expect(io.seal).not.toHaveBeenCalled();
    expect(io.signDelete).not.toHaveBeenCalled();
  });

  it("seals a changed text and a new one, and signs for the removed ones", async () => {
    const page = opened(stored);
    const next = { planModePrompt: "Plan twice.", skillTriggers: [page.skillTriggers[1], { toolName: "gmail", skillSlug: "Mail", when: "after", prompt: "Be polite." }] };
    const { config, textDeleteSignature } = await sealAgentConfig(next, stored, io);
    expect(config["planModePrompt"]).toEqual({ sealed: "planModePrompt=Plan twice." });
    const [, added] = config["skillTriggers"] as Array<{ id: string; prompt: unknown }>;
    expect(added!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(added!.prompt).toEqual({ sealed: `trigger.${added!.id}=Be polite.` });
    expect(textDeleteSignature).toBe(`signed:${id("b")},${id("c")}`);
    expect(next.skillTriggers[1]).not.toHaveProperty("id");
  });

  it("sends a marker the browser could not open back as it is", async () => {
    io.open.mockImplementationOnce(async (v) => v);
    expect((await sealAgentConfig(stored, stored, io)).config).toEqual(stored);
    expect(io.seal).not.toHaveBeenCalled();
  });
});
