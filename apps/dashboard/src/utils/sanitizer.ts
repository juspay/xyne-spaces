import { isOwnImageSrc } from '../components/Markdown/AnswerImage';
import { API_BASE_URL } from '../config';

export const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  'ul',
  'ol',
  'li',
  'span',
  'div',
  'code',
  'pre',
  'a',
  'blockquote',
  'img',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'del',
  's',
  'mark',
  'button',
  'hi',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'colgroup',
  'col',
]);

const ALLOWED_ATTRS: Record<string, string[]> = {
  a: ['href', 'target', 'rel'],
  span: ['class', 'data-*', 'data-has-history'],
  div: ['class', 'data-*'],
  code: ['class'],
  pre: ['class'],
  mark: ['class'],
  blockquote: ['class', 'data-slack', 'style'],
  ol: ['start', 'type'],
  ul: ['type'],
  img: ['src', 'alt', 'title', 'class', 'data-emoji', 'data-emoji-id'],
  table: ['class'],
  thead: ['class'],
  tbody: ['class'],
  tr: ['class'],
  td: ['class', 'colspan', 'rowspan'],
  th: ['class', 'colspan', 'rowspan'],
  colgroup: ['class'],
  col: ['class', 'span'],
};

const SAFE_PROTOCOLS = ['http:', 'https:', 'mailto:'];

export const isValidURL = (url: string): boolean => {
  try {
    const u = new URL(url, window.location.origin);
    return SAFE_PROTOCOLS.includes(u.protocol);
  } catch {
    return false;
  }
};

// CSS that can fetch. A backslash can spell any of these, so it counts too.
const LOADING_CSS = /url\(|image(-set)?\(|src\(|cross-fade\(|\\/i;

/** A style object (a flow card's) without the entries that would fetch; the same object when none does. */
export const withoutStyleLoads = <T extends object>(style: T): T => {
  const kept = Object.entries(style).filter(
    ([, value]) => typeof value !== 'string' || !LOADING_CSS.test(value),
  );
  return kept.length === Object.keys(style).length ? style : (Object.fromEntries(kept) as T);
};

const withoutCssLoads = (style: string): string =>
  style
    .split(';')
    .filter(declaration => !LOADING_CSS.test(declaration))
    .join(';');

const isInsideSlackBlockquote = (el: HTMLElement): boolean => {
  let current: HTMLElement | null = el.parentElement;
  while (current) {
    if (
      current.tagName.toLowerCase() === 'blockquote' &&
      current.getAttribute('data-slack') === 'true'
    ) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
};

const sanitizeAttributes = (el: HTMLElement): void => {
  const tag = el.tagName.toLowerCase();
  const allowed = ALLOWED_ATTRS[tag] || [];
  const insideSlackBlockquote = isInsideSlackBlockquote(el);

  [...el.attributes].forEach((attr: Attr) => {
    const name = attr.name.toLowerCase();

    if (name.startsWith('on')) {
      el.removeAttribute(attr.name);
      return;
    }

    if (tag === 'a' && name === 'href') {
      if (!isValidURL(attr.value)) el.removeAttribute('href');
      return;
    }

    // Before the allowlist: blockquotes and Slack content keep their style.
    if (name === 'style' && LOADING_CSS.test(attr.value)) {
      el.setAttribute('style', withoutCssLoads(attr.value));
    }

    if (name === 'src') {
      const v = (attr.value || '').trim().toLowerCase();
      if (v.startsWith('javascript:') || v.startsWith('data:') || v.startsWith('vbscript:')) {
        el.removeAttribute(attr.name);
      } else if (tag === 'img' && !(isValidURL(attr.value) && isOwnImageSrc(attr.value))) {
        // A remote image would load with no click. Custom emojis saved with another
        // origin are rebuilt on ours.
        const id =
          el.getAttribute('data-emoji-id') ||
          /\/api\/emojis\/([^/]+)\/stream/.exec(attr.value)?.[1];
        if (id && /^[\w-]+$/.test(id)) {
          el.setAttribute('src', `${API_BASE_URL}/emojis/${id}/stream`);
        } else {
          el.removeAttribute('src');
        }
      }
      return;
    }

    if (['action', 'formaction'].includes(name)) {
      const v = (attr.value || '').trim().toLowerCase();
      if (v.startsWith('javascript:') || v.startsWith('data:') || v.startsWith('vbscript:')) {
        el.removeAttribute(attr.name);
      }
      return;
    }

    // Allow style, src, alt, disabled attributes if inside slack blockquote
    if (insideSlackBlockquote && ['style', 'src', 'alt', 'disabled'].includes(name)) {
      return;
    }

    const isAllowed = allowed.some(a => a === name || (a === 'data-*' && name.startsWith('data-')));
    if (!isAllowed) el.removeAttribute(attr.name);
  });
};

const DROPPED_TAGS = new Set(['script', 'style', 'template', 'iframe', 'object', 'embed']);

// Works on a snapshot of the elements: unwrapping a node while walking a live TreeWalker
// ended the walk and left every later element unsanitised.
export const sanitizeDomTree = (root: HTMLElement): void => {
  for (const node of Array.from(root.querySelectorAll('*'))) {
    if (!root.contains(node)) continue;
    const tag = node.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) {
      node.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      node.replaceWith(...Array.from(node.childNodes));
      continue;
    }
    sanitizeAttributes(node as HTMLElement);
  }
};

export const sanitizeHtmlString = (html: string): string => {
  if (!html) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  sanitizeDomTree(doc.body);
  return doc.body.innerHTML;
};

export const htmlToPlainText = (html: string): string => {
  if (!html) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  sanitizeDomTree(doc.body);
  return (doc.body.textContent || '').trim();
};

/** What stands in for a remote image: `RemoteImageLink`, as DOM. */
const remoteImageStandIn = (img: Element, src: string): Element => {
  const alt = img.getAttribute('alt');
  const label = alt ? `Image: ${alt}` : 'Image';
  let url: URL | undefined;
  try {
    url = new URL(src.trim(), window.location.href);
  } catch {
    url = undefined;
  }
  const isWeb = url?.protocol === 'http:' || url?.protocol === 'https:';
  // Inside a link it stays text: a link cannot hold another.
  const linked = isWeb && !img.closest('a');
  const el = img.ownerDocument.createElement(linked ? 'a' : 'span');
  el.textContent = `${label} (${isWeb ? url?.host : 'not shown'})`;
  if (linked && url) {
    el.setAttribute('href', url.href);
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer nofollow');
  }
  return el;
};

const stripRemoteLoads = (root: ParentNode): void => {
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const tag = el.localName;
    if (
      ['source', 'link', 'base', 'iframe', 'frame', 'object', 'embed'].includes(tag) ||
      (tag === 'meta' && el.hasAttribute('http-equiv')) ||
      (tag === 'style' &&
        (/@import/i.test(el.textContent ?? '') || LOADING_CSS.test(el.textContent ?? ''))) ||
      // SVG animation can write a remote address into an href after the fact.
      /href/i.test(el.getAttribute('attributeName') ?? '')
    ) {
      el.remove();
      continue;
    }
    // A declarative shadow root inside a template renders when the page is parsed again.
    if (el instanceof HTMLTemplateElement) stripRemoteLoads(el.content);

    const isSvg = el.namespaceURI === 'http://www.w3.org/2000/svg';
    for (const { name, value } of Array.from(el.attributes)) {
      if (name === 'style') {
        if (LOADING_CSS.test(value)) el.setAttribute(name, withoutCssLoads(value));
      } else if (['srcset', 'imagesrcset'].includes(name)) {
        el.removeAttribute(name);
      } else if (
        ['poster', 'background'].includes(name) ||
        (name === 'src' && tag !== 'img') ||
        // image, use, feImage; other browsers also follow a pattern's or gradient's.
        (['href', 'xlink:href'].includes(name) && isSvg && tag !== 'a')
      ) {
        if (!isOwnImageSrc(value)) el.removeAttribute(name);
      } else if (isSvg && LOADING_CSS.test(value.replace(/url\(\s*['"]?#[^)]*\)/gi, ''))) {
        // fill, filter, mask and the like may name another site's resource beside a #reference.
        el.removeAttribute(name);
      }
    }

    const src = el.getAttribute('src');
    if (tag === 'img' && src && !isOwnImageSrc(src)) {
      el.replaceWith(remoteImageStandIn(el, src));
    }
  }
};

/**
 * html with nothing that loads from another site by itself: a remote image becomes a link, and
 * other remote sources are removed. Does not remove scripts: sanitise first.
 */
export const withoutRemoteLoads = (html: string): string => {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  stripRemoteLoads(doc);
  // Leading <style> elements are parsed into the head.
  const styles = Array.from(doc.head.querySelectorAll('style'), style => style.outerHTML);
  return styles.join('') + doc.body.innerHTML;
};
