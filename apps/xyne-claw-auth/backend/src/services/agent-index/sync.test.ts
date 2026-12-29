import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ entries: [] as Array<{ id: string; content: string; tags: string[] }>, remove: vi.fn() }));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../../db.js", () => ({ prisma: {} }));
vi.mock("./bank.js", () => ({
  ensureAgentIndexBank: async () => "bank",
  memory: () => ({ listMemories: async () => ({ memories: m.entries }), deleteMemory: m.remove }),
}));

const { listBankEntries, removeAgentFromIndex } = await import("./sync.js");

describe("agent index entries", () => {
  beforeEach(() => {
    m.remove.mockReset().mockResolvedValue(undefined);
    m.entries = ["identity", "persona", "usage"].map((kind) => ({ id: kind, content: kind, tags: ["agent:helper", `kind:${kind}`] }));
  });

  it("reads leave the retired kind out", async () => {
    expect((await listBankEntries("org-1")).map((b) => b.kind)).toEqual(["identity", "usage"]);
  });

  it("a delete that fails is reported, after the others are tried", async () => {
    expect(await removeAgentFromIndex("helper", "org-1")).toBe(3);
    m.remove.mockReset().mockResolvedValue(undefined).mockRejectedValueOnce(new Error("down"));
    await expect(removeAgentFromIndex("helper", "org-1")).rejects.toThrow("1 of 3");
    expect(m.remove).toHaveBeenCalledTimes(3);
  });
});
