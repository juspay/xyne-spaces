/** A web page's HTML as plain text and as markdown, for the reader process (main.ts). */
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";

const UNSEEN = /^<(script|style|template|noscript)(?=[\s/>]|$)/i;
const LINE_TAG = /^<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|title|tr|ul)\b/i;
const CELL_TAG = /^<\/?t[dh]\b/i;
/** `<script/>`: closed where it opens, in XHTML. An unquoted value ending in "/" doesn't close it. */
const SELF_CLOSED = /<\w+(?:\s[^<>]*[\s"'])?\/>/y;

/** The named characters met so far. Past the limit (there are some 2,200 names) the rest stay as written. */
const named = new Map<string, string>();
const MAX_NAMED = 3_000;

function entity(whole: string, name: string): string {
  if (!name.startsWith("#")) {
    const known = named.get(name);
    if (known !== undefined || named.size >= MAX_NAMED) return known ?? whole;
    const text = parseHTML(`<p>${whole}</p>`).document.querySelector("p")?.textContent ?? whole;
    named.set(name, text);
    return text;
  }
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

/** Where the tag that `from` is in ends (its ">"), or -1. A ">" in a quoted attribute value doesn't end it. */
function tagEnd(html: string, from: number): number {
  const next = /[>=]/g;
  next.lastIndex = from;
  for (let found = next.exec(html); found; found = next.exec(html)) {
    if (found[0] === ">") return found.index;
    let at = next.lastIndex;
    while (/\s/.test(html[at] ?? "")) at += 1;
    const quote = html[at];
    const close = quote === '"' || quote === "'" ? html.indexOf(quote, at + 1) : -1;
    next.lastIndex = close === -1 ? at : close + 1;
  }
  return -1;
}

/** The text between the tags, in one pass and without a DOM. */
export function plainText(html: string): string {
  const parts: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      parts.push(html.slice(at));
      break;
    }
    if (open > at) parts.push(html.slice(at, open));
    if (!/[a-z/!?]/i.test(html[open + 1] ?? "")) {
      parts.push("<");
      at = open + 1;
      continue;
    }
    const tag = html.slice(open, open + 12);
    const unseen = UNSEEN.exec(tag)?.[1];
    let from = open;
    SELF_CLOSED.lastIndex = open;
    if (unseen && !SELF_CLOSED.test(html)) {
      const close = new RegExp(`</${unseen}(?=[\\s/>])`, "gi");
      close.lastIndex = open;
      from = close.exec(html)?.index ?? -1;
    }
    const comment = tag.startsWith("<!--");
    const end = from === -1 ? -1 : comment ? html.indexOf("-->", from) : tagEnd(html, from);
    if (end === -1) break;
    if (LINE_TAG.test(tag)) parts.push("\n");
    else if (CELL_TAG.test(tag)) parts.push(" ");
    at = end + (comment ? 3 : 1);
  }
  return parts
    .join("")
    .replace(/&(#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi, entity)
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();
}

export function toMarkdown(html: string): string {
  // linkedom returns a `{ document, ... }` ducktyping the standard DOM
  // surface. Readability's constructor wants a nominal `Document` (from
  // the DOM lib) which we don't include in this server-side tsconfig;
  // linkedom's `document` provides every method Readability actually
  // touches, so we cast through `unknown` to bypass the nominal check.
  const { document } = parseHTML(html);
  const reader = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]);
  const article = reader.parse();
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  return article?.content ? td.turndown(article.content) : td.turndown(html);
}
