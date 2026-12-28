/**
 * Shared helpers for turning message HTML into plain text or Markdown.
 *
 * Single-pass regex cleanups can leave fragments behind (`<scr<b>ipt>` becomes
 * `<script>`) and chained entity decoding can decode twice (`&amp;lt;` becomes
 * `<`). These helpers avoid both, so call sites should use them instead of
 * writing their own tag-stripping or entity-decoding regexes.
 */

/** Applies `pattern` repeatedly until the string stops changing. */
export function replaceUntilStable(input: string, pattern: RegExp, replacement = ''): string {
  let previous: string;
  let output = input;
  do {
    previous = output;
    output = output.replace(pattern, replacement);
  } while (output !== previous);
  return output;
}

/** Matches an HTML tag. */
export const HTML_TAG = /<[^>]+>/g;

/** Like `HTML_TAG`, but also matches an empty `<>`. */
export const HTML_TAG_OR_EMPTY = /<[^>]*>/g;

/** Removes every HTML tag, including tags reassembled by a previous removal. */
export function stripHtmlTags(html: string, tagPattern: RegExp = HTML_TAG): string {
  // No tag can start after the last `>`; searching there is slow for a run of `<`.
  const end = html.lastIndexOf('>') + 1;
  return replaceUntilStable(html.slice(0, end), tagPattern) + html.slice(end);
}

/** Wraps the trimmed content of each `<tag>…</tag>` in a Markdown marker. */
export function wrapTagContent(html: string, tags: string, marker: string): string {
  const pattern = new RegExp(`<(?:${tags})\\b[^>]*>([\\s\\S]*?)</(?:${tags})>`, 'gi');
  return html.replace(pattern, (_, inner: string) => `${marker}${inner.trim()}${marker}`);
}

/** Bold, italic and underline tags to Markdown. Underline needs `md4cFlags.underline`. */
export function convertEmphasisTags(html: string): string {
  let md = wrapTagContent(html, 'strong|b', '**');
  md = md.replace(
    // The text stops at the first `</u>`, so a pair that does not match is not searched to the end.
    /<(?:em|i)\b[^>]*>\s*<u\b[^>]*>([^<]*(?:<(?!\/u>)[^<]*)*)<\/u>\s*<\/(?:em|i)>/gi,
    (_, inner: string) => `*__${inner.trim()}__*`,
  );
  md = wrapTagContent(md, 'u', '__');
  return wrapTagContent(md, 'em|i', '*');
}

const MAX_WHITESPACE_RUN = 100;
const MAX_BREAK_RUN = 50;
const LONG_WHITESPACE = new RegExp(`\\s{${MAX_WHITESPACE_RUN},}`, 'g');
const LONG_BREAK_RUN = new RegExp(`(?:<br\\s*/?>\\s*){${MAX_BREAK_RUN},}`, 'gi');

/** Shortens runs of whitespace or `<br>` that no real message contains. */
export function capHtmlRuns(html: string): string {
  return html
    .replace(LONG_WHITESPACE, run => run.slice(0, MAX_WHITESPACE_RUN))
    .replace(LONG_BREAK_RUN, '<br>'.repeat(MAX_BREAK_RUN));
}

const MAX_BROKEN_TAGS = 20;
const MAX_QUOTES_IN_TAG = 100;
const MAX_TAG_DEPTH = 300;
/** Each unclosed tag makes the converters search the rest, once for every few of its attributes. */
const MAX_UNCLOSED_COST = 10_000_000;
const ATTRIBUTE_LENGTH = 20;
/** The tags whose end the converters search for. */
const PAIRED_TAG =
  /^(?:a|b|blockquote|body|cite|citation|code|codeblock|del|em|i|li|mention|ol|p|pre|s|script|span|strike|strong|style|table|t[dhr]|u|ul)$/;

const countOf = (text: string, part: string): number => text.split(part).length - 1;

/**
 * True for HTML so broken or deeply nested that the regex converters would
 * freeze the app or overflow the stack. Scans the text once.
 */
export function isUnsafeToConvert(html: string): boolean {
  let unclosed = countOf(html.slice(html.lastIndexOf('<![endif]') + 1), '<!--[if');
  let broken = 0;
  const open: string[] = [];
  const costs: number[] = [];

  for (const [, body = '', end] of html.matchAll(/<([^<>]*)(>?)/g)) {
    if (!end && !body.startsWith('!--') && ++broken > MAX_BROKEN_TAGS) return true;
    if (countOf(body, '"') + countOf(body, "'") > MAX_QUOTES_IN_TAG) return true;

    // Read as the converters do: `<b/>` and `<b-x>` open a `b`, and only `</b>` closes it.
    const [, slash, rawName, rest = ''] = /^(\/?)([a-z][a-z0-9]*)([^]*)/i.exec(body) ?? [];
    const name = rawName?.toLowerCase();
    if (!end || !name || !PAIRED_TAG.test(name)) continue;
    if (!slash) {
      if (open.push(name) > MAX_TAG_DEPTH) return true;
      costs.push(1 + rest.length / ATTRIBUTE_LENGTH);
      continue;
    }
    const start = open.lastIndexOf(name);
    if (rest || start < 0) continue;
    open.length = start;
    for (const cost of costs.splice(start).slice(1)) unclosed += cost;
  }

  for (const cost of costs) unclosed += cost;
  return unclosed * html.length > MAX_UNCLOSED_COST;
}

/** Plain text for HTML that `isUnsafeToConvert` rejects; never searches past the next `<`. */
export function unsafeHtmlToText(html: string): string {
  const text = html
    .replace(/<(?:script|style|title)\b[^<>]*>[^<]*/gi, '')
    .replace(/<a\b[^<>]*>/gi, tag => `${/\bhref="(https?:[^"]*)"/i.exec(tag)?.[1] ?? ''} `)
    .replace(/<(?:br|\/?(?:p|div|li|tr))\b[^<>]*>/gi, '\n')
    .replace(/<\/?t[dh]\b[^<>]*>/gi, ' ')
    .replace(/<[/!a-z][^<>]*>/gi, '');
  return decodeBasicEntities(text)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Decodes named (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;`) and
 * numeric (`&#39;`, `&#x27;`) entities in one pass, so decoded text is never
 * decoded again. Unknown or out-of-range entities are left as they are.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#')) {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const value = Number.parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      return value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Single-pass decode of exactly the entities in `entities` (keyed by the text between
 * `&` and `;`). Names match case-sensitively unless listed in `ignoreCase`. Anything
 * else is left as it is, and decoded text is never decoded again.
 */
export function decodeEntitySet(
  text: string,
  entities: Readonly<Record<string, string>>,
  ignoreCase: readonly string[] = [],
): string {
  return text.replace(/&([#a-z0-9]+);/gi, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(entities, name)) return entities[name] as string;
    const lower = name.toLowerCase();
    return ignoreCase.includes(lower) && Object.prototype.hasOwnProperty.call(entities, lower)
      ? (entities[lower] as string)
      : match;
  });
}

const BASIC_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"' };

/** `&nbsp;` (any case), `&amp;`, `&lt;`, `&gt;`, `&quot;`. */
export const decodeBasicEntities = (text: string): string =>
  decodeEntitySet(text, BASIC_ENTITIES, ['nbsp']);

/** Same as `decodeBasicEntities`, plus `&#39;`. */
export const decodeBasicEntitiesWithApos = (text: string): string =>
  decodeEntitySet(text, { ...BASIC_ENTITIES, '#39': "'" }, ['nbsp']);

/** Same set as `decodeBasicEntitiesWithApos`, but every name is case-sensitive. */
export const decodeBasicEntitiesExact = (text: string): string =>
  decodeEntitySet(text, { ...BASIC_ENTITIES, '#39': "'" });

const ATTR_ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"' };

/**
 * An attribute value the editor escaped, decoded in one pass: `&amp;`, `&lt;`,
 * `&gt;`, `&quot;`, and an apostrophe as `&#39;`, `&#x27;` or `&apos;`.
 */
function decodeAttrValue(text: string): string {
  return text.replace(/&(amp|lt|gt|quot);|&(?:#0*39|#x0*27|apos);/gi, (match, named?: string) =>
    named === undefined ? "'" : (ATTR_ENTITIES[named] ?? match),
  );
}

/**
 * The key="value" / key='value' pairs of an opening tag, values decoded. Each
 * quote ends only its own kind, so an apostrophe inside double quotes stays.
 */
export function parseHtmlAttrs(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pairRegex = /(\w+(?:-\w+)*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = pairRegex.exec(attrString)) !== null) {
    attrs[m[1] ?? ''] = decodeAttrValue(m[2] ?? m[3] ?? '');
  }
  return attrs;
}
