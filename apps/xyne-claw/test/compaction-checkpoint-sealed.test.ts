import { test, expect, vi, beforeEach } from "vitest";

// The answer is reference markers under the data plane: the headings are counted there (`match`).
const matchCounts = vi.fn();
vi.mock("../src/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), matchCounts: (...a: unknown[]) => matchCounts(...a) }));

import { looksLikeCompactionCheckpointAnywhere } from "../src/agent.js";

const SEALED = "⟦ref:r_0123456789abcdef01234567⟧";

beforeEach(() => matchCounts.mockReset());

test("a sealed answer with two checkpoint headings is a checkpoint, counted at the data plane", async () => {
  matchCounts.mockResolvedValue([1, 0, 0, 0, 1, 0]);
  expect(await looksLikeCompactionCheckpointAnywhere(SEALED)).toBe(true);
  const [text, patterns] = matchCounts.mock.calls[0]!;
  expect(text).toBe(SEALED);
  expect(patterns).toContain("(?m)^## Next Steps\\s*$");
});

test("one heading, or a count that can't be made, is not a checkpoint", async () => {
  matchCounts.mockResolvedValueOnce([1, 0, 0, 0, 0, 0]);
  expect(await looksLikeCompactionCheckpointAnywhere(SEALED)).toBe(false);
  matchCounts.mockResolvedValueOnce(null);
  expect(await looksLikeCompactionCheckpointAnywhere(SEALED)).toBe(false);
});

test("plain text is checked locally, without the data plane", async () => {
  expect(await looksLikeCompactionCheckpointAnywhere("## Progress\nx\n## Next Steps\ny")).toBe(true);
  expect(matchCounts).not.toHaveBeenCalled();
});
