import { beforeEach, describe, expect, it, vi } from "vitest";

import { setUpReader } from "../reader/index.js";
import { longLinks } from "../tools/long-links.fixture.js";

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

  it.each([
    ["128 characters of query", `?${"a=b&".repeat(32)}`.slice(0, 128), `?${"a=b&".repeat(33)}`.slice(0, 129)],
    ["50 characters a parameter", `?a=${"b.".repeat(25)}`, `?a=${"b.".repeat(25)}b`],
    ["31 characters of one run", `?a=${"b".repeat(29)}`, `?a=${"b".repeat(32)}`],
    ["2,000 characters in all", "a/".repeat(990), "a/".repeat(991)],
  ])("fetches up to %s, and no more", async (_what, most, more) => {
    safeFetch.mockImplementation(async () => new Response("ok"));
    expect(text(await callWebfetchTool("webfetch", { url: `https://example.com/${most}` }))).toBe("ok");
    expect(text(await callWebfetchTool("webfetch", { url: `https://example.com/${more}` }))).toMatch(/^Error: .*limit|^Error: .*base64-shaped/);
    expect(safeFetch).toHaveBeenCalledTimes(1);
  });

  it.each(Object.entries({ ...longLinks().open, ...longLinks().refused, ...longLinks().signIn }))("doesn't fetch a long or a sign-in link: %s", async (_what, url) => {
    expect(text(await callWebfetchTool("webfetch", { url }))).toMatch(/^Error: /);
    expect(safeFetch).not.toHaveBeenCalled();
  });
});

describe("pages are read in a process of their own", () => {
  const page = (html: string) => safeFetch.mockResolvedValueOnce(new Response(html, { headers: { "content-type": "text/html" } }));

  it("other work goes on while a page is parsed", async () => {
    page(`<html><body><article>${"<p>Some <b>words</b>, and a <a href='/x'>link</a>, in a paragraph of a long article.</p>".repeat(8_000)}</article></body></html>`);
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 10);
    const result = text(await callWebfetchTool("webfetch_high_limit", { url: "https://example.com/long" }));
    clearInterval(timer);
    expect(result).toContain("**words**");
    // Read in this process, the page would hold back every tick but a few.
    expect(ticks).toBeGreaterThan(10);
  }, 60_000);

  it("a large page comes back as its text, to the end, with the high limit", async () => {
    page(`<html><body><table>${"<tr><td>name</td><td>value</td></tr>".repeat(160_000)}</table><p>last entry</p></body></html>`);
    const result = text(await callWebfetchTool("webfetch_high_limit", { url: "https://example.com/dump" }));
    expect(result).toMatch(/^\[WARNING: .*\]\n\nname value\nname value\n/);
    expect(result).toMatch(/\nlast entry$/);
  }, 60_000);

  it("the text of a page is what a reader would see", async () => {
    const shown = `<a title="1 > 0" href=/x>link</a> <template-card>card</template-card> &#8377;5 &#x20AC;6 &ndash; Soci&eacute;t&eacute; m&sup2; &unknown; 1 < 2<script src=https://a.example/>var a = 1;</script>`;
    page(`<html><script src="a"/><body><template>unseen</template><p>${shown}</p><!-- unseen -->${"<i></i>".repeat(800_000)}</body></html>`);
    expect(text(await callWebfetchTool("webfetch_high_limit", { url: "https://example.com/signs" }))).toMatch(/\]\n\nlink card ₹5 €6 – Société m² &unknown; 1 < 2$/);
  }, 60_000);

  it("a page of many script tags with tags in their values is read in time", async () => {
    page(`<html><body><p>first</p>${'<script a="</script>"'.repeat(30_000)}</body></html>`);
    const from = performance.now();
    expect(text(await callWebfetchTool("webfetch_high_limit", { url: "https://example.com/tags" }))).toContain("first");
    expect(performance.now() - from).toBeLessThan(15_000);
  }, 60_000);

  it("a large data file is not parsed at all", async () => {
    setUpReader({ unavailable: true });
    const data = `{ "rows" : "${"x".repeat(6_000_000)}" }`;
    safeFetch.mockResolvedValueOnce(new Response(data, { headers: { "content-type": "application/json" } }));
    expect(text(await callWebfetchTool("webfetch_high_limit", { url: "https://example.com/data.json" })) === data).toBe(true);
    setUpReader({});
  });
});
