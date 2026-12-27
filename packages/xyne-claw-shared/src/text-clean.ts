/**
 * Text clean-up in time that grows with the text's length, whatever it holds. A pattern like
 * `<[^>]+>` reads on to the end of the text from every `<` that no `>` follows, and `[ \t]+\n`
 * reads a run of spaces again from each of its characters.
 */

/** `text.replace(tag, by)` for a pattern whose every match ends in `>`: only the text up to the last `>` is searched. */
export function replaceTags(text: string, tag: RegExp, by: string | ((match: string, ...groups: string[]) => string)): string {
  const end = text.lastIndexOf(">") + 1;
  return end === 0 ? text : text.slice(0, end).replace(tag, by as string) + text.slice(end);
}

export function stripTags(text: string, by = ""): string {
  return replaceTags(text, /<[^>]+>/g, by);
}

/** Take spaces and tabs off the end of every line that a newline ends. */
export function trimLineEnds(text: string): string {
  return text.replace(/(?<![ \t])[ \t]+\n/g, "\n");
}

/** Put `by` in place of `<name …>…</name>` and what is in it; one that is never closed stays. */
export function dropElement(html: string, name: string, by = ""): string {
  const open = new RegExp(`<${name}\\b[^>]*>`, "gi");
  const close = new RegExp(`</${name}>`, "gi");
  const end = html.lastIndexOf(">") + 1;
  const searched = html.slice(0, end);
  let out = "";
  let at = 0;
  for (let start = open.exec(searched); start; start = open.exec(searched)) {
    close.lastIndex = open.lastIndex;
    if (!close.exec(searched)) break;
    out += html.slice(at, start.index) + by;
    at = open.lastIndex = close.lastIndex;
  }
  return out + html.slice(at);
}

/** Replace every `<a href="url">inner</a>` with what `by` gives for it; a link that is never closed stays. Of several `href` the last counts. */
export function replaceLinks(html: string, by: (url: string, inner: string) => string): string {
  const open = /<a\b[^>]*>/gi;
  const close = /<\/a>/gi;
  const end = html.lastIndexOf(">") + 1;
  const searched = html.slice(0, end);
  let out = "";
  let at = 0;
  for (let start = open.exec(searched); start; start = open.exec(searched)) {
    const url = /^[\s\S]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(start[0]);
    if (!url) continue;
    const from = open.lastIndex;
    close.lastIndex = from;
    const closed = close.exec(searched);
    if (!closed) break;
    out += html.slice(at, start.index) + by(url[1] ?? url[2] ?? "", html.slice(from, closed.index));
    at = open.lastIndex = close.lastIndex;
  }
  return out + html.slice(at);
}
