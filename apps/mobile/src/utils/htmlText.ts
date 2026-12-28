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
