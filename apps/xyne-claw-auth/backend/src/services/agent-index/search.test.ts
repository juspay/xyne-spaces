import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ hits: [] as Array<{ text: string; score: number; tags: string[] }> }));
vi.mock("./bank.js", () => ({ ensureAgentIndexBank: async () => "bank", memory: () => ({ recall: async () => state.hits }) }));
vi.mock("./sync.js", () => ({ listBankEntries: async () => [] }));

const { findAgents } = await import("./search.js");

describe("findAgents", () => {
  beforeEach(() => {
    state.hits = ["hidden-1", "hidden-2", "mine", "shared"].map((slug, i) => ({ text: slug, score: 1 - i / 10, tags: [`agent:${slug}`, "kind:identity"] }));
  });

  it("agents the caller may not see take no place in the shortlist", async () => {
    const found = await findAgents("org-1", "need", { limit: 2, visible: new Set(["mine", "shared"]) });
    expect(found.map((m) => m.slug)).toEqual(["mine", "shared"]);
  });
});
