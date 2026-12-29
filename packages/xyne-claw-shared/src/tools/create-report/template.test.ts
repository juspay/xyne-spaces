import { describe, expect, it } from "vitest";
import { buildHtmlDocument, extractThemeStyles, REPORT_CSP_META, sanitizeHtmlBody, sanitizeThemeCss } from "./template.js";
import { createHtmlReportTool } from "./tools.js";

function decodeReport(result: string): string {
  const [, base64] = result.split("\n");
  return Buffer.from(base64 ?? "", "base64").toString("utf8");
}

describe("extractThemeStyles", () => {
  it("pulls style blocks out of the markdown and leaves code fences alone", () => {
    const md = '<style>.hero { color: red; }</style>\n# Report\n\n```html\n<style>.doc { x: 1 }</style>\n```\n<STYLE media="print">.p { a: b }</STYLE>';
    const out = extractThemeStyles(md);
    expect(out.css).toBe(".hero { color: red; }\n.p { a: b }");
    expect(out.markdown).toContain("```html\n<style>.doc { x: 1 }</style>\n```");
    expect(out.markdown).not.toContain(".hero");
  });
});

describe("sanitizeThemeCss", () => {
  it("keeps selectors and rules, including child combinators and safe inline images", () => {
    const css = ".doc > h2 { color: #123; background: url(data:image/png;base64,iVBORw0KGgo=); }";
    expect(sanitizeThemeCss(css)).toBe(css);
  });

  it("drops anything that could leave the style element or reach the network", () => {
    const out = sanitizeThemeCss(
      '@import url("https://evil.example/x.css"); .a { background: url(https://evil.example/p.png); } </style><script>alert(1)</script> .b { width: expression(alert(1)); behavior: url(x.htc); } .c { background: url("data:image/svg+xml;base64,PHN2Zz4="); }',
    );
    expect(out).not.toMatch(/@import|evil\.example|<|expression\(|behavior|svg\+xml/i);
    expect(out).toContain(".a { background: none; }");
  });
});

describe("sanitizeThemeCss and what a browser would load", () => {
  it.each([
    ["a{b:\\75rl(https://x.example/p)}", "a{b:none}"],
    ["a{b:\\000075 r\\l(https://x.example/p)}", "a{b:none}"],
    ["a{b:u<rl(https://x.example/p)}", "a{b:none}"],
    ["a{b:\\<75rl(https://x.example/p)}", "a{b:none}"],
    ["@\\69mport 'https://x.example/c;d'; a{b:c}", "a{b:c}"],
    ["a{b:ur\\6\\63 (x)}", "a{b:ur\\6 c(x)}"],
    // Not closed, or not well formed.
    ["a{b:url(https://x.example/p", "a{b:none"],
    // An import ends at its own semicolon.
    ["@import /* team's fonts; */ 'font.css'; .a{color:red}", ".a{color:red}"],
    ["@import 'theme.css' /* don't keep */; .a{color:red}", ".a{color:red}"],
    ["@import url(https://x.example/css2?family=Inter:wght@400;600&display=swap); .a{color:red}", ".a{color:red}"],
    ["a{b:red url(icon\\)dark.png)}", "a{b:red none}"],
    [".a,.javascript:hover{color:red}", ".a,.javascript:hover{color:red}"],
    ['a{b:url("https://x.example/p" x)}', 'a{b:none("https://x.example/p" x)}'],
    // The other functions that name a file, however their hyphens are written.
    ['a{b:-webkit-image-set("p" 1x)}', 'a{b:-webkit-none("p" 1x)}'],
    ['a{b:image\\-set("p" 1x)}', 'a{b:none("p" 1x)}'],
    ['a{b:image\\2dset("p" 1x)}', 'a{b:none("p" 1x)}'],
    ['a{b:\\2dwebkit\\00002Dimage\\2d set("p" 1x)}', 'a{b:\\2d webkit\\00002D none("p" 1x)}'],
    ['a{b:image("p") src("p")}', 'a{b:none("p") none("p")}'],
    // What stood on both sides of a removed part doesn't join.
    ["a{b:ujavascript:rl(x)}", "a{b:u rl(x)}"],
    // A string ends with its line, and a comment at its end: what follows is read.
    ['a{b:"x\nurl(https://x.example/p) "}', 'a{b:"x\nnone "}'],
    ['/* " */ a{b:url(https://x.example/p) "}', '/* " */ a{b:none "}'],
    ['a{b:\\" url(https://x.example/p) "}', 'a{b:\\" none "}'],
  ])("%j", (css, expected) => {
    expect(sanitizeThemeCss(css)).toBe(expected);
  });

  it.each([
    '.md\\:x::before{content:"\\\\u"} .w-1\\/2{color:red}',
    '.a::before{content:"image() src(x) url(y) @import \\" url(z)"}',
    "/* no @import or url( here */ .a{color:red}",
    "@font-face{src:url('data:image/png;base64,AA==')}",
  ])("keeps %j", (css) => {
    expect(sanitizeThemeCss(css)).toBe(css);
  });

  it.each([
    ["spaces", `a{b:url(${" ".repeat(100_000)}`, "a{b:none"],
    ["a string", `a{b:url("${" ".repeat(100_000)}`, "a{b:none"],
    ["a string its line ends", `a{b:url("${" ".repeat(100_000)}\nx)}`, `a{b:none("${" ".repeat(100_000)}\nx)}`],
    ["more urls", `a{b:${"url(a".repeat(20_000)}`, "a{b:none"],
    ["more urls before a backslash", `a{b:${"url(a".repeat(20_000)}\\`, "a{b:none"],
    ["an import of urls", `@import ${"url(".repeat(49_000)}`, ""],
  ])("takes a long url that never closes in its stride: %s", (_name, css, expected) => {
    const started = Date.now();
    expect(sanitizeThemeCss(css)).toBe(expected);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("buildHtmlDocument", () => {
  it("states what the page may load before anything it holds", () => {
    const html = buildHtmlDocument({ title: "t", body: "<p>x</p>" });
    expect(html.split("<style>")[0]).toContain(REPORT_CSP_META);
    for (const rule of ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src http: https: data: blob:"]) {
      expect(REPORT_CSP_META).toContain(`${rule};`);
    }
  });

  it("emits the theme after the default stylesheet so it overrides it", () => {
    const html = buildHtmlDocument({ title: "t", body: "<p>x</p>", themeCss: ".doc { color: red; }" });
    const defaultAt = html.indexOf("<style>");
    const themeAt = html.indexOf("<style>.doc { color: red; }</style>");
    expect(themeAt).toBeGreaterThan(defaultAt);
    expect(buildHtmlDocument({ title: "t", body: "" }).match(/<style>/g)).toHaveLength(1);
  });
});

describe("create-html-report with a theme", () => {
  it("keeps the theme and its class names while the body stays sanitized", async () => {
    const result = await createHtmlReportTool.execute({
      title: "RCA",
      summary: "IAM denied CreatePolicy.",
      detailsMarkdown:
        '<style>.editorial h2 { font-family: Georgia; } .callout > p { margin: 0; }</style>\n\n<section class="editorial"><h2>Cause</h2><div class="callout" style="color:red" onclick="x()"><p>Denied</p></div></section>\n\n<script>alert(1)</script>',
    }, {} as never);
    const html = decodeReport(String(result));
    expect(html).toContain("<style>.editorial h2 { font-family: Georgia; } .callout > p { margin: 0; }</style>");
    expect(html).toContain('<section class="editorial">');
    expect(html).toContain('<div class="callout">');
    expect(html).not.toMatch(/onclick|<script|style="color/);
  });

  it("is unchanged for reports without a style block", async () => {
    const result = await createHtmlReportTool.execute({ title: "Plain", summary: "s", detailsMarkdown: "# Hi\n\ntext" }, {} as never);
    expect(decodeReport(String(result)).match(/<style>/g)).toHaveLength(1);
    expect(sanitizeHtmlBody("<style>.x{}</style><p>a</p>")).toBe("<p>a</p>");
  });
});

describe("create-html-report with a full HTML document", () => {
  it("does not turn indented sections into escaped code blocks", async () => {
    const doc = `<!DOCTYPE html>
<html><head><title>Audit</title><style>html{scroll-behavior:smooth}.wrap{color:red}</style></head>
<body>
<div class="wrap">
  <header><p class="eyebrow">x</p><button class="theme">Toggle theme</button></header>
  <main>
    <section><h2>01</h2><p>ok</p></section>

    <section>
      <h2>02 / EKS</h2>
      <table><tr><td>eks-apoc</td></tr></table>
    </section>
  </main>
</div>
</body></html>`;
    const result = await createHtmlReportTool.execute({ title: "Audit", summary: "s", detailsMarkdown: doc }, {} as never);
    const html = decodeReport(result as string);
    expect(html).not.toContain("&lt;section");
    expect(html).not.toContain("<pre><code>");
    expect(html).toContain("<h2>02 / EKS</h2>");
    expect(html).toContain("<td>eks-apoc</td>");
    expect(html).not.toContain("Toggle theme");
    expect(html).toContain("scroll-behavior:smooth");
    expect(html).not.toContain("Generated by Xyne Claw");
    expect(html.match(/<title>/g)?.length).toBe(1);
  });

  it("still renders markdown input through marked", async () => {
    const result = await createHtmlReportTool.execute({ title: "R", summary: "s", detailsMarkdown: "# Hi\n\n    code" }, {} as never);
    const html = decodeReport(result as string);
    expect(html).toContain("<pre><code>code");
    expect(html).toContain("Generated by Xyne Claw");
  });
});

describe("sanitizeThemeCss scroll-behavior", () => {
  it("keeps scroll-behavior but strips behavior", () => {
    expect(sanitizeThemeCss("html{scroll-behavior:smooth}")).toBe("html{scroll-behavior:smooth}");
    expect(sanitizeThemeCss("a{behavior:url(x.htc)}")).not.toContain("behavior");
  });
});
