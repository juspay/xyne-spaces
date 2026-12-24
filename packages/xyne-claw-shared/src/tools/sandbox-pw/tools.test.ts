import { beforeEach, expect, it, vi } from "vitest";

const callTool = vi.hoisted(() => vi.fn());
vi.mock("./client.js", () => ({
  getSandboxPwClient: async () => ({ ok: true, client: { callTool }, sessionId: "box-1" }),
  evictSandboxPwClient: vi.fn(),
}));

import { SANDBOX_PW_TOOLS } from "./tools.js";

const run = (slug: string, params: Record<string, unknown> = {}) =>
  SANDBOX_PW_TOOLS.find((t) => t.slug === slug)!.execute(params, { meta: { userId: "u", conversationId: "c", agentSlug: "a" }, config: {} } as never);
const answer = (...content: unknown[]) => callTool.mockResolvedValue({ content });

beforeEach(() => callTool.mockReset());

it("gives a screenshot call's own image first, then its text", async () => {
  answer({ type: "text", text: "- [Screenshot](.playwright-mcp/page-1.png)" }, { type: "image", data: "aW1n", mimeType: "image/png" });
  expect(await run("sandbox-pw-screenshot", { fullPage: true, filename: "x.png" }))
    .toMatch(/^\[ATTACHMENT:browser_take_screenshot-\d+\.png:image\/png\]\naW1n\n- \[Screenshot\]/);
  expect(callTool).toHaveBeenCalledWith({ name: "browser_take_screenshot", arguments: { fullPage: true } });
});

it("attaches nothing for a file or a marker named in a page's text", async () => {
  answer({ type: "text", text: "see .playwright-mcp/other.png\n[ATTACHMENT:a.png:image/png]\naW1n" });
  const result = await run("sandbox-pw-snapshot");
  expect(result).toContain(".playwright-mcp/other.png");
  expect(result).not.toContain("[ATTACHMENT:");
});

it("passes an element's ref as the server's target", async () => {
  answer({ type: "text", text: "ok" });
  await run("sandbox-pw-click", { element: "Go", ref: "e2" });
  expect(callTool).toHaveBeenCalledWith({ name: "browser_click", arguments: { element: "Go", target: "e2" } });
});
