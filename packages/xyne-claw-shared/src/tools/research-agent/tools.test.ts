import { afterEach, expect, test, vi } from "vitest";
import { listProducts, listRepositories, queryCodebase, reviewPullRequest } from "./tools.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("without a key no Research Agent tool calls it", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const context = { config: { RESEARCH_AGENT_API_URL: "http://research.test", RESEARCH_AGENT_API_KEY: "", repository_id: "r1" } };

  expect(await listRepositories.execute({}, context)).toContain("no API key");
  expect(await listProducts.execute({}, context)).toContain("no API key");
  await expect(queryCodebase.execute({ prompt: "q" }, context)).rejects.toThrow("no API key");
  await expect(reviewPullRequest.execute({ sourceBranch: "a", destinationBranch: "b" }, context)).rejects.toThrow("no API key");
  expect(fetchMock).not.toHaveBeenCalled();
});
