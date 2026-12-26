import { expect, it, vi } from "vitest";
import type { ToolExecutionContext } from "../types.js";
import { queryCodebase, reviewPullRequest } from "./tools.js";

const serviceFetch = vi.hoisted(() => vi.fn());
vi.mock("../../mcp/outbound.js", async (original) => ({ ...(await original<typeof import("../../mcp/outbound.js")>()), serviceFetch }));

it.each([
  { tool: queryCodebase, slug: "query-codebase", params: { prompt: "where is it?" } },
  { tool: reviewPullRequest, slug: "review-pull-request", params: { sourceBranch: "a", destinationBranch: "b" } },
])("$slug starts its session with the run's id as metadata", async ({ tool, params }) => {
  serviceFetch.mockReset();
  serviceFetch.mockResolvedValueOnce(Response.json({ id: "s1" })).mockImplementation(async () => new Response('event: complete\ndata: {"response":"ok"}\n\n'));
  const config = { RESEARCH_AGENT_API_URL: "https://research.test", repository_id: "r1" };
  const meta = { userId: "u1", userEmail: "person@example.test", conversationId: "c1" };
  await tool.execute(params, { config, meta, sessionId: "run-1" } as unknown as ToolExecutionContext);
  const { body } = serviceFetch.mock.calls[0]![2] as { body: string };
  expect((JSON.parse(body) as { metadata: unknown }).metadata).toEqual({ runId: "run-1" });
});
