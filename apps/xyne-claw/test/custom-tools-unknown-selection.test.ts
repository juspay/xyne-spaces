import { describe, expect, it } from "vitest";
import { loadCustomTools } from "../src/custom-tools.js";

/** Slugs a saved selection may still hold that no tool is registered for. */
const UNREGISTERED = ["deep-research", "genius-analytics", "genius-investigation"];

const load = (custom: string[], openPalette = "off") =>
  loadCustomTools({ tools: { custom, openPalette } }, { agentSlug: "ask-ai", userId: "u1" }).tools.map((t) => t.name).sort();

describe("a selection with slugs no tool is registered for", () => {
  it.each(["off", "all"])("loads the same tools as the selection without them (palette %s)", (palette) => {
    const known = ["web-search", "query-codebase", "generate-image"];
    const tools = load([...UNREGISTERED, ...known], palette);
    expect(tools).toEqual(load(known, palette));
    expect(tools).toEqual(expect.arrayContaining(known));
    for (const slug of UNREGISTERED) expect(tools).not.toContain(slug);
  });

  it("loads when it holds nothing else", () => {
    expect(load(UNREGISTERED)).toEqual(load([]));
  });
});
