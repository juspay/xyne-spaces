import { test, expect, vi, beforeEach } from "vitest";

// A shared agent's curation reads the bank claw-auth names; with none it curates nothing.
const listMemories = vi.fn(async () => ({ memories: [] }));
const llm = vi.fn();
vi.mock("xyne-claw-shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("xyne-claw-shared")>()),
  getMemoryProvider: () => ({ listMemories }),
}));
vi.mock("@xyne/litellm-client", () => ({ fetchLiteLLMWithRetry: llm }));

const { distillSession, distillLargeTranscript } = await import("../src/curator.js");
const t = { sessionId: "s1", agentSlug: "helper", userId: "u1", task: "t", result: "r", toolsUsed: [] };

beforeEach(() => {
  listMemories.mockClear();
  llm.mockReset();
});

test("no bank id: no curation, no slug-only bank read", async () => {
  await expect(distillSession(t)).resolves.toEqual([]);
  await expect(distillSession(t, "  ")).resolves.toEqual([]);
  await expect(distillLargeTranscript({ ...t, transcript: "x".repeat(50_000) })).resolves.toEqual([]);
  expect(listMemories).not.toHaveBeenCalled();
  expect(llm).not.toHaveBeenCalled();
});

test("reads the named bank's subsystems", async () => {
  llm.mockRejectedValue(new Error("no llm in tests"));
  await distillSession(t, "xyne-0a1b2c3d4e5f-helper").catch(() => []);
  expect(listMemories).toHaveBeenCalledWith("xyne-0a1b2c3d4e5f-helper", { limit: 200 });
});
