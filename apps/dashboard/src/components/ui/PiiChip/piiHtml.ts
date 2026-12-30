// Hidden-value tokens inside HTML that is about to be rendered (messages, descriptions, search
// result titles and snippets). Two repairs keep a raw token string from ever reaching the screen.
import {
  buildDlpRedactedSpan,
  buildDlpTokenSpan,
  parseDlpToken,
  stripDlpTokens,
} from '@xyne/shared';
import { splitPiiText } from './piiText';

const HIGHLIGHT_TAG = /<\/?hi>/gi;
// The inside of a text token (`⟦…`) or of a `data-dlp-*="…` attribute value, with any search
// highlight tags that were put into it.
const TOKEN_RUN = /(⟦|data-dlp-[a-z0-9]+\s*=\s*")((?:[^"⟧<]|<\/?hi>)*)/gi;

/**
 * Search highlighting marks matched words with `<hi>` and can mark a word inside a token string
 * (`dlp1.<hi>PHONE</hi>.…`), which breaks the token. This removes the marks from inside tokens.
 * Call it on the HTML string before it is parsed.
 */
export function repairPiiHighlights(html: string): string {
  if (!html.includes('dlp1') || !/<hi>/i.test(html)) {
    return html;
  }
  return html.replace(
    TOKEN_RUN,
    (_match, open: string, inside: string) => open + inside.replace(HIGHLIGHT_TAG, ''),
  );
}

/**
 * Turns every plain-text token (`⟦dlp1.…⟧`) and card marker found in the text of `root` into
 * the span form, so one renderer branch draws the chip for both stored forms. A ticket title
 * copied into a message, or a highlighted title in a search result, arrives as text like this.
 */
export function liftTextPiiTokens(root: HTMLElement): void {
  if (!root.textContent?.includes('⟦dlp1')) {
    return;
  }
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.textContent?.includes('⟦dlp1')) {
      targets.push(node as Text);
    }
  }
  for (const node of targets) {
    const fragment = doc.createDocumentFragment();
    for (const part of splitPiiText(node.textContent ?? '')) {
      if (part.kind === 'text') {
        fragment.appendChild(doc.createTextNode(part.text));
        continue;
      }
      const span = doc.createElement('span');
      if (part.kind === 'token') {
        span.setAttribute('data-dlp-token', part.token);
        span.setAttribute('data-dlp-type', part.type);
        span.textContent = `[${part.type}]`;
      } else {
        span.setAttribute('data-dlp-redacted', 'CARD');
        span.setAttribute('data-dlp-last4', part.last4);
        span.textContent = `[CARD ending ${part.last4}]`;
      }
      fragment.appendChild(span);
    }
    node.parentNode?.replaceChild(fragment, node);
  }
}

/** True when the element is a genuine token span (its attribute parses as a token). */
export const isPiiTokenSpan = (el: Element | null | undefined): boolean =>
  !!el && parseDlpToken(el.getAttribute('data-dlp-token') ?? '') !== null;

/**
 * The same lift for a string that a markdown renderer will parse: every plain-text token and card
 * marker becomes its span form, which the renderer's span branch draws as a chip.
 */
export function textPiiTokensToSpans(text: string): string {
  if (!text.includes('⟦dlp1')) {
    return text;
  }
  return splitPiiText(text)
    .map(part =>
      part.kind === 'text'
        ? part.text
        : part.kind === 'token'
          ? buildDlpTokenSpan(part.token)
          : /^[0-9]{4}$/.test(part.last4)
            ? buildDlpRedactedSpan(part.last4)
            : '[CARD]',
    )
    .join('');
}

// A fenced block (closed or still open at the end of the text) or an inline code span.
const MARKDOWN_CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/g;

/**
 * Markdown text made ready for its renderer. Outside code, a token becomes its span form (a
 * chip). Inside a code block or inline code the renderer prints markup as it is written, so a
 * token there becomes its placeholder (`[PHONE]`): neither the span nor the token string shows.
 */
export function markdownPiiTokens(text: string): string {
  if (!text.includes('dlp1')) {
    return text;
  }
  return text
    .split(MARKDOWN_CODE)
    .map((part, index) => (index % 2 === 1 ? stripDlpTokens(part) : textPiiTokensToSpans(part)))
    .join('');
}
