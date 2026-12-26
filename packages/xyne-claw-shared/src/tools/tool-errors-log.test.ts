import { afterEach, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { deepResearchTool } from "./deep-research/tools.js";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../mcp/outbound.js", async (original) => ({ ...(await original<typeof import("../mcp/outbound.js")>()), serviceFetch: fetchMock }));

afterEach(() => vi.restoreAllMocks());

it("deep-research: an unreadable reply is in the answer, its log line names the error", async () => {
  const write = vi.spyOn(logger, "write").mockReturnValue(true);
  fetchMock.mockResolvedValue(new Response("zebra"));

  const out = await deepResearchTool.execute({ topic: "t" }, { config: { XYNE_AI_EXTENDED_URL: "https://research.test" } });

  expect(out).toContain("zebra");
  const lines = JSON.stringify(write.mock.calls);
  expect(lines).toContain("[deep-research] error: SyntaxError");
  expect(lines).not.toContain("zebra");
});
