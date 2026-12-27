import { describe, expect, it } from "vitest";
import { hasSealedText, openSealedTexts, sealedTextMarkers, withoutSealedTexts, SEALED_TEXT_NOTE } from "../text-refs.js";
import { OWN_WRITE_TOOLS_WITHOUT_TEXT, OWN_WRITE_TOOL_TEXT, sealedCardParams } from "./own-write-tools.js";
import { getAllCustomTools } from "./registry.js";

/** Their MCP servers serve them (custom-tools.ts skips them), so mcp.ts registers their fields. */
const SERVED_AS_MCP = new Set(["custom:google", "custom:microsoft"]);
const id = (n: number) => `r_${String(n).padStart(24, "0")}`;
const ref = (n: number) => `⟦ref:${id(n)}⟧`;

type Schema = { properties?: Record<string, Schema>; items?: Schema };
const field = (schema: Schema | undefined, pointer: string): Schema | undefined =>
  pointer.slice(1).split("/").reduce<Schema | undefined>((s, key) => (key === "*" ? s?.items : s?.properties?.[key]), schema);

describe("our own write tools", () => {
  const own = getAllCustomTools().filter((t) => !SERVED_AS_MCP.has(t.source));

  it("are each on the list, or named as having no free text", () => {
    const missing = own.filter((t) => t.isWriteTool && !Object.hasOwn(OWN_WRITE_TOOL_TEXT, t.slug) && !OWN_WRITE_TOOLS_WITHOUT_TEXT.has(t.slug));
    expect(missing.map((t) => t.slug)).toEqual([]);
  });

  it("have every listed field in their schema", () => {
    for (const [slug, pointers] of Object.entries(OWN_WRITE_TOOL_TEXT)) {
      if (slug === "propose-agent") continue; // The runtime's own (propose-agent.ts), checked there.
      const tool = own.find((t) => t.slug === slug);
      expect(pointers.filter((p) => !field(tool?.inputSchema as Schema | undefined, p)), slug).toEqual([]);
    }
  });

  it("put sealed texts on the card and leave the rest", () => {
    const params = { slug: "helper", tools: ["a"], description: ref(1), summary: "", promptEdits: [{ oldText: ref(2), newText: ref(3) }] };
    const card = sealedCardParams("update-agent", params);
    expect(card).toEqual({ slug: "helper", tools: ["a"], description: `sealed:${id(1)}`, summary: "", promptEdits: [{ oldText: `sealed:${id(2)}`, newText: `sealed:${id(3)}` }] });
    expect(sealedCardParams("update-agent", card!)).toEqual(card);
    expect(sealedTextMarkers(card)).toEqual(params);
  });

  it.each([
    { description: "readable" },
    { description: `see ${ref(1)}` },
    { description: 7 },
    { promptEdits: [{ oldText: ref(1), newText: "readable" }] },
    { promptEdits: "readable" },
  ])("give no card for a free text that isn't sealed: %j", (params) => {
    expect(sealedCardParams("update-agent", params)).toBeUndefined();
  });

  it("are filled into the card's texts, and a code block's text can't close it", async () => {
    const card = [`**description:**\n\`\`\`\nsealed:${id(1)}\n\`\`\`\nafter`, { a: `sealed:${id(2)}` }, `sealed:${id(3)}`];
    const asked: string[][] = [];
    const open = async (markers: string[]) => {
      asked.push(markers);
      return markers.map((m) => (m === ref(1) ? "a\n```\n**b**" : m === ref(2) ? `sealed:${id(1)}` : m));
    };
    expect(await openSealedTexts(card, open)).toEqual(["**description:**\n````\na\n```\n**b**\n````\nafter", { a: `sealed:${id(1)}` }, `sealed:${id(3)}`]);
    expect(asked).toEqual([[ref(1), ref(2), ref(3)]]);
  });

  it("show a note where a text can't be opened", () => {
    expect(hasSealedText({ a: [`x sealed:${id(1)}`] })).toBe(true);
    expect(withoutSealedTexts([`x sealed:${id(1)}`, 2])).toEqual([`x ${SEALED_TEXT_NOTE}`, 2]);
  });
});
