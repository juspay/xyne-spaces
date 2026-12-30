// Plain scans over outside HTML. A lazy or `[^>]*` regex is quadratic on many unclosed openings
// (an email body is outside input), so the cleaners here find tags with indexOf and stay linear.

/** The most text a cleaner that only feeds a prompt reads of a value; the rest is dropped. */
export const MAX_SCANNED_TEXT = 256 * 1024;

/**
 * `text` with every tag replaced, as `/<[^>]*>/g` finds them: from a `<` to the first `>` after
 * it. `replacement` gives what a tag becomes, or `null` to keep it (`/<[^>]+>/` keeps `<>`).
 * A `<` with no `>` after it is kept.
 */
export function replaceTags(text: string, replacement: (tag: string) => string | null = () => ''): string {
  let out = '';
  let from = 0;
  let at = text.indexOf('<');
  while (at !== -1) {
    const end = text.indexOf('>', at + 1);
    if (end === -1) break;
    const replaced = replacement(text.slice(at, end + 1));
    if (replaced === null) {
      at = text.indexOf('<', at + 1);
      continue;
    }
    out += text.slice(from, at) + replaced;
    from = end + 1;
    at = text.indexOf('<', from);
  }
  return out + text.slice(from);
}

/** Tags removed until none is left, so `<<b>script>` cannot rebuild a tag from what is left. */
export function stripAllTags(text: string): string {
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = replaceTags(current);
  } while (current !== previous);
  return current;
}

/** `<tag` starts a tag of that name: the next character ends the name (`\b`), so `<styles>` is not `<style>`. */
const tagNameEnds = (tag: string) => (lower: string, at: number): boolean => !/[a-z0-9_]/.test(lower.charAt(at + tag.length));

/** `<tag …>…</tag …>` spans removed: the closing tag may carry spaces before its `>` (`</script >`). */
export function removeElements(html: string, tag: string): string {
  const open = `<${tag}`;
  const lower = html.toLowerCase();
  let out = '';
  let from = 0;
  let at = lower.indexOf(open, from);
  while (at !== -1) {
    if (!tagNameEnds(open)(lower, at)) {
      at = lower.indexOf(open, at + 1);
      continue;
    }
    const closeAt = lower.indexOf(`</${tag}`, lower.indexOf('>', at));
    const closeEnd = closeAt === -1 ? -1 : lower.indexOf('>', closeAt);
    if (lower.indexOf('>', at) === -1 || closeEnd === -1) break;
    out += html.slice(from, at);
    from = closeEnd + 1;
    at = lower.indexOf(open, from);
  }
  return out + html.slice(from);
}
