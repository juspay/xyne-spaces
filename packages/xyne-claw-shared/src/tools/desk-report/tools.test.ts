import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import sanitizeHtml from "sanitize-html";
import { REPORT_CSP_META } from "../create-report/template.js";
import { createDeskReportTool } from "./tools.js";

async function fullReport(detailsMarkdown: string, title = "T"): Promise<string> {
  const result = String(await createDeskReportTool.execute({ title, summary: "s", detailsMarkdown }, {} as never));
  return Buffer.from(result.split("\n")[1] ?? "", "base64").toString("utf8");
}
async function report(detailsMarkdown: string, title?: string): Promise<string> {
  const html = await fullReport(detailsMarkdown, title);
  // The document's own script and style aside.
  return html.slice(html.indexOf("<body>"), html.indexOf("<script>"));
}
const chart = (payload: unknown) => `\`\`\`chart\n${JSON.stringify(payload)}\n\`\`\``;

/** Every tag of the html with its attributes, as a parser reads them. */
function tags(html: string): Array<{ tag: string; attribs: Record<string, string> }> {
  const seen: Array<{ tag: string; attribs: Record<string, string> }> = [];
  sanitizeHtml(html, {
    allowedTags: false,
    allowedAttributes: false,
    allowVulnerableTags: true,
    transformTags: { "*": (tag, attribs) => (seen.push({ tag, attribs }), { tagName: tag, attribs }) },
  });
  return seen;
}

const ODD = `"'><img src=x onerror=y> & a &quot;`;

describe("create-desk-report charts", () => {
  it("shows a label, value and drilldown as they were written", async () => {
    const drilldown = { verbatims: [ODD], action: ODD };
    const all = tags(await report(chart({ visualType: "BAR_CHART", title: ODD, data: [{ label: ODD, value: ODD, drilldown }, { label: "b", value: 3 }] })));
    expect(all.filter(({ tag }) => tag === "img")).toEqual([]);
    const bar = all.find(({ attribs }) => attribs["data-drilldown"])!.attribs;
    expect(bar["data-label"]).toBe(ODD);
    expect(bar["data-value"]).toBe(ODD);
    expect(JSON.parse(bar["data-drilldown"]!)).toEqual(drilldown);
    expect(all.find(({ attribs }) => attribs["data-total"])!.attribs["data-total"]).toBe("3");
  });

  it("draws and adds up values written as text", async () => {
    const data = [{ label: "a", value: "n/a" }, { label: "b", value: "600" }, { label: "c", value: "1,200" }];
    const bars = tags(await report(chart({ visualType: "BAR_CHART", data }))).filter(({ attribs }) => attribs.class === "dr-bar");
    expect(bars.map(({ attribs }) => [attribs["data-value"], attribs["data-number"], attribs.width])).toEqual([["1,200", "1200", "300"], ["600", "600", "150"], ["n/a", "0", "2"]]);
    const donut = await report(chart({ visualType: "DONUT_CHART", data: [{ label: "a", value: "45%" }, { label: "b", value: "55%" }, { label: "c", value: "n/a" }] }));
    for (const text of ["a — 45% (45%)", "b — 55% (55%)", "c — n/a (0%)"]) expect(donut).toContain(text);
    expect(donut).not.toContain("NaN");
    const compare = (current: unknown, previous: unknown) => report(chart({ visualType: "KPI_COMPARE", data: { current, previous } }));
    expect(await compare(50, 40)).toContain("▲ 25%");
    expect(await compare("45%", 40)).toContain("▲ 13%");
    expect(await compare("1,00,000", "2,00,000")).toContain("▼ 50%");
    expect(await compare("1,200.50", "2,401")).toContain("▼ 50%");
    for (const [current, previous] of [["n/a", 40], [50, "n/a"], [50, 0], ["1,2,3", 40], ["1,234,56,789", 40], ["%", 40], ["", 40]]) {
      const card = await compare(current, previous);
      expect(card).toContain(`>${current}</span>`);
      expect(card).not.toMatch(/[▲▼]|NaN/);
    }
  });

  it("shows a bar's share and its breakdown when clicked", async () => {
    const drilldown = { breakdown: [{ label: "x", value: "1,000" }, { label: "y", value: 200.5 }], trend: [{ x: "d1", y: "600" }, { x: "d2", y: "1,200" }], action: `fix ${ODD}` };
    const click = async (data: unknown) => {
      const { document, Event } = parseHTML(await fullReport(chart({ visualType: "BAR_CHART", data })));
      new Function("document", document.querySelector("body > script")!.textContent!)(document);
      document.querySelector("[data-drilldown]")!.dispatchEvent(new Event("click", { bubbles: true }));
      return document.getElementById("dr-content")!;
    };
    const panel = await click([{ label: ODD, value: "1,200.5", drilldown }, { label: "b", value: 0.5 }]);
    for (const text of [ODD, `fix ${ODD}`, "1,200.5 · 100%", "1,000 · 83%", "200.5 · 17%"]) expect(panel.textContent).toContain(text);
    expect(panel.querySelector("polyline")!.getAttribute("points")).toMatch(/^36\.0,\d+\.\d 308\.0,12\.0$/);
    expect(panel.innerHTML).not.toContain("NaN");
    expect((await click([{ label: "a", value: 0.5, drilldown }, { label: "b", value: 1 }])).textContent).toContain("0.5 · 33%");
    expect(panel.querySelector("img")).toBeNull();
  });

  it("puts a chart only where its block stands as text", async () => {
    const kpi = chart({ visualType: "KPI", data: { value: "42", label: "cost $& %%DESK-CHART-1%%" } });
    const html = await report(`# Hi\n\n%%DESK-CHART-0%%\n\n${kpi}\n\n<pre><img src="https://x.example/a.png" alt="\n${kpi}\n"></pre>`);
    expect(html.match(/>42</g)).toHaveLength(1);
    expect(html).toContain("cost $&amp; %%DESK-CHART-1%%");
    expect(html).toContain("<p>%%DESK-CHART-0%%</p>");
    expect(tags(html).find(({ tag }) => tag === "img")!.attribs.alt!.trim()).toBe("");
  });

  it("escapes the title, drops scripts, styles and handlers, and keeps the text after a tag named in passing", async () => {
    const html = await report(`<script>dropped</script><p style="color:red" onclick="x">text</p>\n\nThe <button> is wrong.\n\n## Next\n\n${chart({ visualType: "KPI", data: { value: "42" } })}`, ODD);
    expect(html).toContain("<p>text</p>");
    expect(html).not.toMatch(/<img|<button|dropped/);
    for (const text of ["is wrong.", "<h2>Next</h2>", ">42<"]) expect(html).toContain(text);
  });

  it("states what the page may load before anything it holds", async () => {
    const html = await fullReport("text", ODD);
    expect(html.split("<style>")[0]).toContain(REPORT_CSP_META);
    expect(parseHTML(html).document.querySelector("head > title")!.textContent).toContain(ODD);
  });
});
