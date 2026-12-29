/**
 * Self-contained HTML template for create-html-report.
 *
 * The whole document — including CSS — is inlined so the resulting file is
 * standalone (no external fonts, no CDN deps). Users download it, double-click,
 * and it opens in any browser with usable typography on mobile + desktop +
 * print. Dark mode follows the OS via `prefers-color-scheme: dark`.
 *
 * The body slot is filled with already-rendered HTML (output of
 * `marked.parse()`). Any sanitization happens BEFORE this template wraps it.
 */

import sanitizeHtml from "sanitize-html";

export interface HtmlTemplateInput {
  /** Becomes both <title> and the visible <h1>. */
  title: string;
  /** Subtitle line under the H1 (e.g. agent slug + timestamp). Optional. */
  subtitle?: string;
  /** Pre-rendered HTML body — output of marked.parse() after sanitization. */
  body: string;
  themeCss?: string;
  /** When false, omit the default <header>/<footer> chrome — used when the
   *  agent supplied a complete HTML document that carries its own. */
  chrome?: boolean;
}

const MAX_THEME_CSS_CHARS = 200_000;
const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

export function extractThemeStyles(markdown: string): { css: string; markdown: string } {
  const blocks: string[] = [];
  const parts = markdown.split(/(```[\s\S]*?```)/g);
  const rest = parts
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(STYLE_BLOCK_RE, (_match, css: string) => {
            blocks.push(css);
            return "";
          }),
    )
    .join("");
  return { css: blocks.join("\n"), markdown: rest };
}

/** Letters written as escapes (`\75rl`) as plain letters; every other escape keeps its meaning. */
function plainLetters(css: string): string {
  return css.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([\s\S]))/gi, (match, hex: string | undefined, char: string | undefined) => {
    if (hex === undefined) return /[a-z]/i.test(char ?? "") ? char! : match;
    const code = parseInt(hex, 16);
    const letter = code < 128 ? String.fromCharCode(code) : "";
    // The space ends the escape, so that a letter after it can't become part of it.
    return /[a-z]/i.test(letter) ? letter : `\\${hex} `;
  });
}

// A string as a browser reads it: up to its closing quote, or to the end of the line.
const CSS_STRING = String.raw`(?:"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?)`;

/** What a theme may not hold, or (first group) a comment, string or escape, which stays as written. */
const THEME_RE = new RegExp(
  [
    String.raw`(\/\*[\s\S]*?(?:\*\/|$)|${CSS_STRING}|\\[\s\S])`,
    // Up to its own `;`, not one in a comment, a url or a string.
    String.raw`@import(?:\/\*[\s\S]*?(?:\*\/|$)|url\([^"')]*\)?|${CSS_STRING}|[^;"'])*;?`,
    // A url, or one the end of the text closes. The string is read once, whole: (?=(x))\2.
    String.raw`url\(\s*(?:(?=(${CSS_STRING}))\2\s*|((?!["')\s])(?:\\[\s\S]?|[^)\\])*))(?:\)|$)`,
    // A url that isn't well formed, which a browser may still load, and the other functions that name a file.
    String.raw`(url\(|image(?:-|\\-|\\0*2d )set\(|(?<![\w-])(?:image|src)\()`,
    String.raw`expression\s*\(`,
    String.raw`(?<![\w-])(?:-moz-binding|behavior)\s*:[^;}]*`,
    String.raw`(?<!\.)javascript:`,
  ].join("|"),
  "gi",
);

/**
 * Keeps a theme's rules, without anything that loads a file; a `url()` of an embedded image stays.
 * What is taken out leaves `none` or a space, so its neighbours don't join.
 */
export function sanitizeThemeCss(css: string): string {
  return plainLetters(css.slice(0, MAX_THEME_CSS_CHARS).replace(/</g, ""))
    .replace(THEME_RE, (match: string, kept?: string, quoted?: string, bare?: string, opened?: string) => {
      if (kept !== undefined) return match;
      if (opened !== undefined) return "none(";
      if (!/^url\(/i.test(match)) return " ";
      return SAFE_DATA_IMAGE_RE.test((quoted?.slice(1, -1) ?? bare ?? "").trim()) ? match : "none";
    })
    .trim();
}

/** What a report may load: its own inline scripts, styles and fonts, and images. No fetch, frame, plugin, form or outside script. */
export const REPORT_CSP_META =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src http: https: data: blob:; font-src data:; base-uri 'none'; form-action 'none'" />`;

const CSS = `
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --fg: #1f2937;
    --fg-muted: #6b7280;
    --border: #e5e7eb;
    --code-bg: #f3f4f6;
    --code-fg: #111827;
    --accent: #2563eb;
    --table-row-alt: #fafafa;
    --quote-border: #d1d5db;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f0f10;
      --fg: #e5e7eb;
      --fg-muted: #9ca3af;
      --border: #2a2a2c;
      --code-bg: #1a1a1c;
      --code-fg: #f1f5f9;
      --accent: #60a5fa;
      --table-row-alt: #18181a;
      --quote-border: #3a3a3d;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  }
  .container {
    max-width: 920px;
    margin: 0 auto;
    padding: 32px 24px 80px;
  }
  header { border-bottom: 1px solid var(--border); padding-bottom: 16px; margin-bottom: 28px; }
  header h1 { font-size: 28px; line-height: 1.2; margin: 0 0 6px; font-weight: 700; }
  header .subtitle { color: var(--fg-muted); font-size: 13px; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.6em 0 0.5em; font-weight: 600; }
  h1 { font-size: 24px; }
  h2 { font-size: 20px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
  h3 { font-size: 17px; }
  h4 { font-size: 15px; }
  h5, h6 { font-size: 14px; color: var(--fg-muted); }
  p { margin: 0.6em 0; }
  ul, ol { padding-left: 1.6em; margin: 0.6em 0; }
  li { margin: 0.25em 0; }
  li > p { margin: 0.25em 0; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  strong { font-weight: 600; }
  em { font-style: italic; }
  code {
    background: var(--code-bg);
    color: var(--code-fg);
    padding: 0.1em 0.35em;
    border-radius: 4px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.92em;
  }
  pre {
    background: var(--code-bg);
    color: var(--code-fg);
    padding: 14px 16px;
    border-radius: 8px;
    overflow-x: auto;
    font-size: 13px;
    line-height: 1.5;
    margin: 0.8em 0;
  }
  pre code { background: transparent; padding: 0; border-radius: 0; font-size: inherit; }
  blockquote {
    margin: 0.8em 0;
    padding: 0.2em 0 0.2em 14px;
    border-left: 3px solid var(--quote-border);
    color: var(--fg-muted);
  }
  hr { border: none; border-top: 1px solid var(--border); margin: 1.4em 0; }
  table {
    border-collapse: collapse;
    width: 100%;
    margin: 0.8em 0;
    font-size: 14px;
  }
  th, td {
    text-align: left;
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  th { font-weight: 600; background: var(--code-bg); }
  tbody tr:nth-child(even) td { background: var(--table-row-alt); }
  img { max-width: 100%; height: auto; }
  footer {
    margin-top: 60px;
    padding-top: 16px;
    border-top: 1px solid var(--border);
    color: var(--fg-muted);
    font-size: 12px;
  }
  @media print {
    .container { max-width: none; padding: 0; }
    a { color: inherit; text-decoration: underline; }
  }
`;

/** Build a complete `<!DOCTYPE html>...</html>` string. */
export function buildHtmlDocument(input: HtmlTemplateInput): string {
  const chrome = input.chrome !== false;
  const subtitleHtml = input.subtitle
    ? `<div class="subtitle">${escapeHtml(input.subtitle)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${REPORT_CSP_META}
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.title)}</title>
  <style>${CSS}</style>${input.themeCss ? `\n  <style>${input.themeCss}</style>` : ""}
</head>
<body>
${chrome ? `  <main class="container">
    <header>
      <h1>${escapeHtml(input.title)}</h1>
      ${subtitleHtml}
    </header>
    ${input.body}
    <footer>Generated by Xyne Claw · ${new Date().toISOString()}</footer>
  </main>` : input.body}
</body>
</html>`;
}

/** Text as HTML, for an element or a quoted attribute. */
export function escapeHtml(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Dropped with their text; otherwise a stray <title>/<button> of a full HTML
// document leaks its label into the rendered body.
const DOCUMENT_NON_TEXT_TAGS = ["script", "style", "textarea", "option", "noscript", "title", "head", "button"];

export function sanitizeHtmlBody(html: string, nonTextTags: string[] = DOCUMENT_NON_TEXT_TAGS): string {
  return sanitizeHtml(html, {
    nonTextTags,
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      "img",
      "h1",
      "h2",
      "details",
      "summary",
    ]),
    allowedAttributes: {
      "*": ["class", "id", "align"],
      a: ["href", "name", "target", "rel"],
      img: ["src", "alt", "title", "width", "height"],
      details: ["open"],
      ol: ["start", "type"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan", "scope"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowProtocolRelative: false,
    exclusiveFilter: (frame) => {
      if (frame.tag !== "img") return false;
      const src = (frame.attribs?.src ?? "").trim().toLowerCase();
      return (
        src.startsWith("data:text/html") ||
        src.startsWith("data:image/svg+xml")
      );
    },
  });
}
