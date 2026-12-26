import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const callTool = vi.hoisted(() => vi.fn());
vi.mock("./sandbox-pw/client.js", () => ({
  getSandboxPwClient: async () => ({ ok: true, client: { callTool }, sessionId: "box-1" }),
  evictSandboxPwClient: vi.fn(),
}));
vi.mock("./claw-auth-url.js", () => ({ clawAuthUrl: () => "http://claw-auth" }));

import { openUrl } from "./open-url/tools.js";
import { SANDBOX_PW_TOOLS } from "./sandbox-pw/tools.js";
import { pageNavigate } from "./workspace-browser/tools.js";

const desktop = vi.fn(async () => Response.json({ success: true, data: { ok: false, content: "", unavailable: true } }));
const judge = vi.fn();
const context = { sessionId: "s", meta: { userId: "u", conversationId: "c", agentSlug: "a" }, config: {}, judgeWebEgressInRun: judge } as never;

beforeEach(() => {
  vi.stubGlobal("fetch", desktop.mockClear());
  callTool.mockReset().mockResolvedValue({ content: [{ type: "text", text: "opened" }] });
  judge.mockReset().mockImplementation(async (texts: string[]) => texts.map(() => null));
});
afterEach(() => vi.unstubAllGlobals());

describe.each([pageNavigate, openUrl, SANDBOX_PW_TOOLS.find((t) => t.slug === "sandbox-pw-navigate")!])("the address $slug opens", (tool) => {
  const open = (url: unknown) => tool.execute({ url }, context);
  const nothingOpened = () => {
    expect(desktop).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  };

  it("opens an ordinary page", async () => {
    expect(await open("https://example.com/docs?page=2")).toContain("opened");
    expect(callTool).toHaveBeenCalledWith({ name: "browser_navigate", arguments: { url: "https://example.com/docs?page=2" } });
  });

  it.each([
    ["a mail address", () => "https://example.com/?to=someone@example.org", /PII/],
    ["a mail address with a tab in it", () => "https://example.com/?to=someone@exa\tmple.org", /PII/],
    ["a long query", () => `https://example.com/?${"a=b&".repeat(40)}`, /128-char limit/],
    ["a long parameter", () => `https://example.com/?a=${"a.".repeat(30)}`, /limit 50/],
    ["an encoded run", () => `https://example.com/?a=${randomBytes(18).toString("hex")}`, /base64-shaped/],
  ])("doesn't open one with %s", async (_what, url, why) => {
    expect(await open(url())).toMatch(why);
    nothingOpened();
    expect(judge).not.toHaveBeenCalled();
  });

  it("doesn't open one Jev refuses", async () => {
    judge.mockResolvedValue([{ category: "PII", rule: "jev:pii" }]);
    expect(await open("https://example.com/a-persons-salary")).toMatch(/^Error: Blocked: .*PII/);
    expect(judge).toHaveBeenCalledWith(["https://example.com/a-persons-salary"], "url", expect.any(Number));
    nothingOpened();
  });

  it.each(["http://localhost:5173", "http://app.localhost:3001", "http://127.0.0.1:3001", "http://[::1]:3000"])("opens %s with any query, unasked", async (origin) => {
    expect(await open(`${origin}/login?${"a=b&".repeat(40)}`)).toContain("opened");
    expect(judge).not.toHaveBeenCalled();
  });

  it.each(["https://localhost.example.com", "https://127.0.0.1.example.com"])("checks %s", async (origin) => {
    expect(await open(`${origin}/?to=someone@example.org`)).toMatch(/PII/);
    nothingOpened();
  });

  it.each([undefined, ["https://example.com"], "Open link", "file:///tmp/a"])("doesn't open %j", async (url) => {
    expect(await open(url)).toMatch(/^Error: /);
    nothingOpened();
  });
});
