/** Agent index bank: one org-scoped bank per org, tuned for verbatim documents. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerMemoryProvider, type MemoryProvider } from "xyne-claw-shared";

vi.mock("../../db.js", () => ({ prisma: {} }));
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

const { agentIndexBankId, ensureAgentIndexBank, resetBankCache } = await import("./bank.js");

beforeEach(() => {
  resetBankCache();
  vi.clearAllMocks();
});

describe("agent index bank", () => {
  it("is the org's own bank", async () => {
    expect(agentIndexBankId("o1")).toBe("org:o1:index:agents");

    await expect(ensureAgentIndexBank("o1")).resolves.toBe("org:o1:index:agents");
    expect(provider.ensureBank).toHaveBeenCalledWith("org:o1:index:agents", expect.objectContaining({ retainExtractionMode: "chunks" }));
  });
});
