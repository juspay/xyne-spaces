import { afterEach, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { createPptTool } from "./create-ppt/tools.js";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../mcp/outbound.js", async (original) => ({ ...(await original<typeof import("../mcp/outbound.js")>()), serviceFetch: fetchMock }));

afterEach(() => vi.restoreAllMocks());

it.each([
  ["a refused call", () => new Response("zebra", { status: 503 }), "[create-ppt] error: Error 503"],
  ["slides that aren't JSON", () => Response.json({ choices: [{ message: { content: "a zebra" } }] }), "JSON parse failed. chars=7"],
])("create-ppt: %s is logged by its status or size", async (_what, reply, logged) => {
  const write = vi.spyOn(logger, "write").mockReturnValue(true);
  fetchMock.mockImplementation(async () => reply());

  await createPptTool.execute({ query: "a zebra", num_slides: 3 }, { config: { LITELLM_API_KEY: "test", LITELLM_BASE_URL: "https://gateway.test" } });

  const lines = JSON.stringify(write.mock.calls);
  expect(lines).toContain("queryChars=7");
  expect(lines).toContain(logged);
  expect(lines).not.toContain("zebra");
});
