/**
 * Reading Office XML in one pass: a pattern that looks for a closing tag from every opening one
 * takes far too long on a large part.
 */

/** Excel's own maximum. */
export const EXCEL_MAX_ROWS = 1_048_576;

/** "B12" → column index 1 (0-based). */
export function colIndexOf(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    if (ch < "A" || ch > "Z") break;
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

export interface XmlTag {
  attrs: string;
  selfClosing: boolean;
  /** Where the text after the tag starts. */
  end: number;
}

/** The rest of an opening tag whose name ends at `from`; undefined when it is never closed. */
export function readTag(xml: string, from: number): XmlTag | undefined {
  const next = /"[^"]*"|'[^']*'|>/g; // a quoted value can hold a ">"
  next.lastIndex = from;
  let m = next.exec(xml);
  while (m && m[0] !== ">") m = next.exec(xml);
  if (!m) return undefined;
  const gt = m.index;
  const selfClosing = xml[gt - 1] === "/";
  return { attrs: xml.slice(from, selfClosing ? gt - 1 : gt), selfClosing, end: gt + 1 };
}

export interface XmlElement {
  attrs: string;
  /** Everything up to the first closing tag; empty for a self-closing element. */
  inner: string;
}

/** Each `<tag>` element in order. An element that is never closed ends the scan. */
export function* elements(xml: string, tag: string): Generator<XmlElement> {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let at = 0;
  for (;;) {
    at = xml.indexOf(open, at);
    if (at < 0) return;
    at += open.length;
    if (!/[\s/>]/.test(xml.charAt(at))) continue; // a longer name, such as <a:tbl> for a:t
    const start = readTag(xml, at);
    if (!start) return;
    at = start.end;
    if (start.selfClosing) {
      yield { attrs: start.attrs, inner: "" };
      continue;
    }
    const end = xml.indexOf(close, at);
    if (end < 0) return;
    yield { attrs: start.attrs, inner: xml.slice(at, end) };
    at = end + close.length;
  }
}

/** The text of every `<tag>`, joined and decoded. */
export function textOfTag(xml: string, tag: string): string {
  let out = "";
  for (const { inner } of elements(xml, tag)) out += decodeXmlEntities(inner);
  return out;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#[0-9]+|#x[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (whole, name: string) => {
    const named = NAMED_ENTITIES[name];
    if (named !== undefined) return named;
    const code = name[1] === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
