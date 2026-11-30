import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const provider = { recall: vi.fn(), retain: vi.fn(), listMemories: vi.fn() };
const warn = vi.fn();
const info = vi.fn();

vi.mock("xyne-claw-shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("xyne-claw-shared")>();
  return {
    ...actual,
    getMemoryProvider: () => provider,
    createLogger: () => ({ info, warn, error: vi.fn(), debug: vi.fn() }),
  };
});

let savedUrl: string | undefined;
beforeEach(() => {
  savedUrl = process.env["HINDSIGHT_URL"];
  process.env["HINDSIGHT_URL"] = "http://hindsight.test";
  for (const fn of Object.values(provider)) fn.mockReset();
  warn.mockReset();
  info.mockReset();
});
afterEach(() => {
  if (savedUrl === undefined) delete process.env["HINDSIGHT_URL"];
  else process.env["HINDSIGHT_URL"] = savedUrl;
});

const scope = { orgId: "org-agent", agentId: "cagent1", userOrgId: "org-user" };

async function search(agentSlug: string, memoryScope?: typeof scope) {
  const { buildMemorySearchTool } = await import("../src/memory-search.js");
  const tool = buildMemorySearchTool(agentSlug, "u1", "", memoryScope);
  const res = (await tool.execute("tc", { query: "what do I prefer" })) as { content: Array<{ text: string }> };
  return res.content[0]!.text;
}

async function write(memoryScope?: typeof scope) {
  const { buildMemoryWriteTool } = await import("../src/memory-write.js");
  const tool = buildMemoryWriteTool("digital-twin", "u1", "s1", memoryScope);
  return (await tool.execute("tc", { text: "The user prefers short replies.", subsystem: "style" })) as {
    content: Array<{ text: string }>;
    details: Record<string, unknown>;
  };
}

describe("memory-search banks", () => {
  test("a shared agent reads its id-based bank", async () => {
    provider.recall.mockResolvedValue([{ id: "1", text: "deploys go through Argo", tags: ["shared"] }]);
    const text = await search("assistant", scope);
    expect(provider.recall).toHaveBeenCalledWith("org:org-agent:agent:cagent1", expect.any(String), expect.any(Object));
    expect(text).toContain("deploys go through Argo");
  });

  test("the twin reads the user's own bank, in the user's org", async () => {
    provider.recall.mockResolvedValue([
      { id: "1", text: "MINE", tags: ["user:u1"] },
      { id: "2", text: "THEIRS", tags: ["user:u2"] },
    ]);
    const text = await search("digital-twin", scope);
    expect(provider.recall).toHaveBeenCalledWith("org:org-user:user:u1", expect.any(String), expect.any(Object));
    // The user-tag post-filter still applies.
    expect(text).toContain("MINE");
    expect(text).not.toContain("THEIRS");
  });

  test("without a scope the search fails instead of guessing a bank", async () => {
    const text = await search("assistant");
    expect(text).toBe("Memory search failed. Continue without memory.");
    expect(provider.recall).not.toHaveBeenCalled();
  });

  test("a failure gives the model a generic message, never the error text", async () => {
    const { HindsightRequestError } = await import("xyne-claw-shared");
    provider.recall.mockRejectedValue(new HindsightRequestError("recall", 500));
    const text = await search("assistant", scope);
    expect(text).toBe("Memory search failed. Continue without memory.");
    expect(warn.mock.calls.flat().join(" ")).toContain("status=500");
  });
});

describe("memory-write", () => {
  test("retains on the user's own bank", async () => {
    provider.retain.mockResolvedValue([{ id: "m1" }]);
    const res = await write(scope);
    expect(res.content[0]!.text).toBe("Saved to style memory.");
    expect(res.details).toEqual({ subsystem: "style", id: "m1" });
    expect(provider.retain).toHaveBeenCalledWith("org:org-user:user:u1", [
      expect.objectContaining({ tags: ["user:u1", "subsystem:style", "scope:user", "origin:agent"] }),
    ]);
  });

  test("without a scope the write fails and nothing is retained", async () => {
    const res = await write();
    expect(res.details).toEqual({ error: true });
    expect(provider.retain).not.toHaveBeenCalled();
  });
});

describe("normalizeMemoryScope", () => {
  test("keeps well-formed scopes and drops the rest", async () => {
    const { normalizeMemoryScope } = await import("../src/memory-bank.js");
    expect(normalizeMemoryScope({ orgId: " o1 ", agentId: "a1" })).toEqual({ orgId: "o1", agentId: "a1" });
    expect(normalizeMemoryScope({ orgId: "o1", agentId: "a1", userOrgId: "o2" })).toEqual({ orgId: "o1", agentId: "a1", userOrgId: "o2" });
    expect(normalizeMemoryScope({ orgId: "o1" })).toBeUndefined();
    expect(normalizeMemoryScope("o1")).toBeUndefined();
    expect(normalizeMemoryScope(undefined)).toBeUndefined();
  });
});
