import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hits: [] as Array<{ text: string; score: number; tags: string[] }>, recall: vi.fn() }));
vi.mock("./bank.js", () => ({ ensureAgentIndexBank: async () => "bank", memory: () => ({ recall: state.recall }) }));
vi.mock("./sync.js", () => ({ listBankEntries: async () => [] }));

const { findAgents } = await import("./search.js");

describe("findAgents", () => {
  beforeEach(() => {
    state.recall.mockReset().mockImplementation(async () => state.hits);
    state.hits = ["hidden-1", "hidden-2", "mine", "shared"].map((slug, i) => ({ text: slug, score: 1 - i / 10, tags: [`agent:${slug}`, "kind:identity"] }));
  });

  it("agents the caller may not see take no place in the shortlist", async () => {
    const found = await findAgents("org-1", "need", { limit: 2, visible: new Set(["mine", "shared"]) });
    expect(found.map((m) => m.slug)).toEqual(["mine", "shared"]);
  });

  it("asks for identity and usage entries only", async () => {
    await findAgents("org-1", "need");
    expect(state.recall.mock.calls[0]![2]).toMatchObject({ tagGroups: { tags: ["kind:identity", "kind:usage"], match: "any" } });
  });
});
