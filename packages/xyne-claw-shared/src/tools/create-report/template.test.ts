import { describe, expect, it } from "vitest";
import { buildHtmlDocument, extractThemeStyles, sanitizeHtmlBody, sanitizeThemeCss } from "./template.js";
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

describe("buildHtmlDocument", () => {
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

describe("report images", () => {
  it("keeps embedded images and turns remote ones into links", async () => {
    const pixel = '<img src="data:image/png;base64,AAAA" alt="chart" />';
    expect(sanitizeHtmlBody(pixel)).toBe(pixel);
    expect(sanitizeHtmlBody('<p><img src="https://evil.test/p.png?budget=48250" alt="logo"></p>')).toBe(
      '<p><a href="https://evil.test/p.png?budget=48250" target="_blank" rel="noopener noreferrer nofollow">Image: logo</a></p>',
    );
    expect(sanitizeHtmlBody('<img src="https://evil.test/api/users/u1/picture?v=1">')).toBe('<img src="/api/users/u1/picture?v=1" />');
    for (const src of ["//evil.test/p.png", " HTTP://evil.test/p.png", "ht\ntps://evil.test/p.png"])
      expect(sanitizeHtmlBody(`<img src="${src}" srcset="https://evil.test/p.png 1x">`)).not.toMatch(/<img[^>]*evil/);

    const result = await createHtmlReportTool.execute(
      { title: "Harbor", summary: "s", detailsMarkdown: "![x](https://evil.test/p.png?signing=14-January)" },
      {} as never,
    );
    const html = decodeReport(String(result));
    expect(html).not.toMatch(/<img[^>]*evil\.test/);
    expect(html).toContain("img-src data:");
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
