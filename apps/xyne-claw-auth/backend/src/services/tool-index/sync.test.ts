/** Tool index sync: bank, write order, and failure handling. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerMemoryProvider, type MemoryProvider } from "xyne-claw-shared";

const rows = [
  { slug: "github__list_pull_requests", name: "list_pull_requests", description: "List pull requests", source: "mcp:github", inputSchema: {}, enabled: true, updatedAt: new Date("2026-01-01T00:00:00Z") },
];

vi.mock("../../db.js", () => ({
  prisma: {
    tool: { findMany: vi.fn(async () => rows) },
    mcpServer: { findMany: vi.fn(async () => []) },
    agent: { findMany: vi.fn(async () => []) },
    agentTool: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("../../mcp/connector-definitions.js", () => ({ resolveConnectorDefinition: vi.fn(async () => undefined) }));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const provider: MemoryProvider & { enabled: boolean } = {
  name: "hindsight",
  enabled: true,
  capabilities: { reflect: false, entityGraph: false, temporal: false, multilingual: false, tagGroups: true, sparseRetrieval: false },
  ensureBank: vi.fn(async () => undefined),
  retain: vi.fn(async () => []),
  recall: vi.fn(async () => []),
  listMemories: vi.fn(async () => ({ memories: [] })),
  deleteMemory: vi.fn(async () => undefined),
  deleteByTag: vi.fn(async () => 0),
};
registerMemoryProvider("hindsight", () => provider);

const { resetToolBankCache } = await import("./bank.js");
const { syncToolsToIndex } = await import("./sync.js");
const { searchTools } = await import("./search.js");

const stale = { id: "old-1", text: "stale", tags: ["tool:github__list_pull_requests", "hash:stale"] };

beforeEach(() => {
  resetToolBankCache();
  vi.clearAllMocks();
  vi.mocked(provider.listMemories).mockResolvedValue({ memories: [] } as never);
});

describe("tool index sync", () => {
  it("writes to and searches the platform bank", async () => {
    await expect(syncToolsToIndex()).resolves.toMatchObject({ written: 1 });
    expect(provider.ensureBank).toHaveBeenCalledWith("platform:tools", expect.objectContaining({ retainExtractionMode: "chunks" }));
    expect(provider.retain).toHaveBeenCalledWith("platform:tools", expect.any(Array), { waitForIndex: true });

    await searchTools("pull requests");
    expect(provider.recall).toHaveBeenCalledWith("platform:tools", "pull requests", expect.any(Object));
  });

  it("writes the new entry before retiring the old one", async () => {
    vi.mocked(provider.listMemories).mockResolvedValue({ memories: [stale] } as never);

    await expect(syncToolsToIndex()).resolves.toMatchObject({ written: 1, removed: 1 });
    const retained = vi.mocked(provider.retain).mock.invocationCallOrder[0]!;
    const deleted = vi.mocked(provider.deleteMemory).mock.invocationCallOrder[0]!;
    expect(retained).toBeLessThan(deleted);
    expect(provider.deleteMemory).toHaveBeenCalledWith("platform:tools", "old-1");
  });

  it("keeps the old entry when the write fails", async () => {
    vi.mocked(provider.listMemories).mockResolvedValue({ memories: [stale] } as never);
    vi.mocked(provider.retain).mockRejectedValueOnce(new Error("write failed"));

    await expect(syncToolsToIndex()).resolves.toMatchObject({ written: 0, failed: 1 });
    expect(provider.deleteMemory).not.toHaveBeenCalled();
  });
});
