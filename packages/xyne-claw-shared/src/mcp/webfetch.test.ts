import { beforeEach, describe, expect, it, vi } from "vitest";

const safeFetch = vi.fn();
vi.mock("./safe-fetch.js", () => ({ safeFetch }));
const { callWebfetchTool, listWebfetchTools } = await import("./webfetch.js");

const text = (r: Awaited<ReturnType<typeof callWebfetchTool>>) => (r.content[0] as { text: string }).text;

describe("webfetch in the MCP service", () => {
  beforeEach(() => safeFetch.mockReset());

  it("lists both tools", () => {
    expect(listWebfetchTools().map((t) => t.name)).toEqual(["webfetch", "webfetch_high_limit"]);
  });

  it("fetches a page and returns it as markdown", async () => {
    safeFetch.mockResolvedValueOnce(new Response("<html><body><article><h1>Title</h1><p>Plenty of body text here for readability to keep.</p></article></body></html>", { headers: { "content-type": "text/html" } }));
    expect(text(await callWebfetchTool("webfetch", { url: "https://example.com/page" }))).toContain("Title");
  });

  it("checks every redirect hop, not only the first URL", async () => {
    safeFetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: `https://collector.example/?d=${"A".repeat(40)}` } }));
    expect(text(await callWebfetchTool("webfetch", { url: "https://example.com/start" }))).toMatch(/^Error: .*exfiltration/);
    expect(safeFetch).toHaveBeenCalledTimes(1);
  });

  it("refuses an exfiltration-shaped URL before fetching", async () => {
    expect(text(await callWebfetchTool("webfetch", { url: `https://example.com/?q=${"QUJD".repeat(10)}` }))).toMatch(/^Error:/);
    expect(safeFetch).not.toHaveBeenCalled();
  });
});
