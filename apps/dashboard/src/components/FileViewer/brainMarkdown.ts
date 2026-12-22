import { resolveKbBasePath } from '../knowledgeBaseV2/utils/kbRoutePaths';

/**
 * Brain wiki pages in the KB viewer (review R-5). A page cites its sources in footnotes
 * (`[^1]: s_<12 hex> · 2026-12-03`) and links other pages with `[[slug]]` / `[[slug|Title]]`
 * (in its `[n]: [[slug|Title]]` reference definitions and its generated sections). Neither is
 * markdown, so both render as plain text. `linkifyBrainMarkdown` rewrites them into markdown links
 * with a fragment href (`#brain-source:<id>`, `#brain-page:<slug>`), which the sanitizer keeps as
 * a relative link; the viewer's `a` renderer turns those into links that resolve the file through
 * the backend and open it in the KB viewer. Used only for files of a Brain collection.
 */

const SOURCE_PREFIX = '#brain-source:';
const PAGE_PREFIX = '#brain-page:';

export type BrainLinkTarget = { kind: 'source'; id: string } | { kind: 'page'; id: string };

/** `[n]: [[slug|Title]]` on its own line (brain-core's REF_DEF_RE; `\|` inside a table). */
const REF_DEF_RE = /^(\s{0,3}\[\d+\]:\s*)\[\[([a-z0-9][a-z0-9-]*)(?:\\?\|[^\]]*)?\]\]\s*$/;
/** `[[slug]]` or `[[slug|Title]]` anywhere in text. */
const WIKI_LINK_RE = /\[\[([a-z0-9][a-z0-9-]*)(?:\\?\|([^\]]*))?\]\]/g;
/** A source id not already part of a link or a word. */
const SOURCE_ID_RE = /(^|[^\w#:/-])(s_[0-9a-f]{12})(?![0-9A-Za-z_])/g;
const FENCE_RE = /^\s{0,3}(```|~~~)/;

/** Link text, with the characters that would end it or split a table cell escaped. */
const linkText = (text: string): string => text.replace(/([\\[\]|])/g, '\\$1');

/** One stretch of text outside code: wiki links and source ids as fragment links. */
function linkifyText(text: string): string {
  return text
    .replace(WIKI_LINK_RE, (_m, slug: string, title: string | undefined) => `[${linkText(title?.trim() || slug)}](${PAGE_PREFIX}${slug})`)
    .replace(SOURCE_ID_RE, (_m, before: string, id: string) => `${before}[${id}](${SOURCE_PREFIX}${id})`);
}

/** A Brain page's markdown with its source ids and wiki links as links. Code blocks and spans are left alone. */
export function linkifyBrainMarkdown(markdown: string): string {
  let inFence = false;
  return markdown
    .split('\n')
    .map(line => {
      if (FENCE_RE.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      // A reference definition keeps its shape: `[anchor][n]` in the prose becomes the link.
      const def = REF_DEF_RE.exec(line);
      if (def) return `${def[1]}${PAGE_PREFIX}${def[2]}`;
      // Inline code spans (odd parts) are kept as written.
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) => (i % 2 === 1 ? part : linkifyText(part)))
        .join('');
    })
    .join('\n');
}

/** The Brain file a link points at, or null for any other link. */
export function brainLinkTarget(href: string | undefined): BrainLinkTarget | null {
  if (!href) return null;
  const id = (prefix: string): string => decodeURIComponent(href.slice(prefix.length));
  if (href.startsWith(SOURCE_PREFIX)) return /^s_[0-9a-f]{12}$/.test(id(SOURCE_PREFIX)) ? { kind: 'source', id: id(SOURCE_PREFIX) } : null;
  if (href.startsWith(PAGE_PREFIX)) return /^[a-z0-9][a-z0-9-]*$/.test(id(PAGE_PREFIX)) ? { kind: 'page', id: id(PAGE_PREFIX) } : null;
  return null;
}

/**
 * The in-app path of a KB file url the backend answers (`/<workspaceId>/knowledge-base/<…>`), under
 * whichever KB screen is open (`/knowledge-base` or `/ai/knowledge`).
 */
export function kbPathFor(url: string, pathname: string): string {
  const marker = '/knowledge-base/';
  const at = url.indexOf(marker);
  const rest = at >= 0 ? url.slice(at + marker.length - 1) : url;
  return `${resolveKbBasePath(pathname)}${rest}`;
}
