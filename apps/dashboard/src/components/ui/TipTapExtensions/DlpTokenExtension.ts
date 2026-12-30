// Editor nodes for hidden PII values, so that editing a message, a description or an email keeps
// them. Without these nodes the editor reads `<span data-dlp-token="…">[PAN]</span>` as the
// plain text `[PAN]`, the token is lost on save, and the value can never be shown again.
//
// Each node is an inline atom: it can be deleted as a whole, moved or copied, but its inside
// cannot be edited. It is written back exactly in the stored form (DLP spec section 4.1).
import { Node } from '@tiptap/core';
import { dlpCardPlaceholder, dlpPlaceholder, parseDlpToken } from '@xyne/shared';

/* eslint-disable @typescript-eslint/naming-convention */

export const DlpTokenNode = Node.create({
  name: 'dlpToken',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  // Above the generic span rules (mentions, text styles), which would keep only the text.
  priority: 1100,

  addAttributes() {
    return {
      token: { default: null, rendered: false },
      type: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-dlp-token]',
        getAttrs: (element: HTMLElement | string): { token: string; type: string } | false => {
          const parsed =
            typeof element === 'string'
              ? null
              : parseDlpToken(element.getAttribute('data-dlp-token') ?? '');
          // Not a genuine token string: leave it to the other rules, as plain text.
          return parsed ? { token: parsed.token, type: parsed.type } : false;
        },
      },
    ];
  },

  renderHTML({ node }) {
    const type = String(node.attrs['type'] ?? '');
    return [
      'span',
      { 'data-dlp-token': String(node.attrs['token'] ?? ''), 'data-dlp-type': type },
      dlpPlaceholder(type),
    ];
  },

  renderText({ node }) {
    return dlpPlaceholder(String(node.attrs['type'] ?? ''));
  },

  // What the editor draws on the page: the chip with no token on it. The token stays in the
  // editor's document and is written only by `renderHTML` above (the saved HTML and a copy), so
  // nothing that reads the page (session replay records element attributes) can pick it up.
  addNodeView() {
    return ({ node }) => {
      const type = String(node.attrs['type'] ?? '');
      const dom = document.createElement('span');
      dom.setAttribute('data-dlp-chip', '');
      dom.setAttribute('data-dlp-type', type);
      dom.textContent = dlpPlaceholder(type);
      return { dom };
    };
  },
});

/** A removed card number: only the last four digits were kept. */
export const DlpRedactedNode = Node.create({
  name: 'dlpRedacted',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  priority: 1100,

  addAttributes() {
    return {
      kind: { default: 'CARD', rendered: false },
      last4: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-dlp-redacted]',
        getAttrs: (
          element: HTMLElement | string,
        ): { kind: string; last4: string | null } | false =>
          typeof element === 'string'
            ? false
            : {
                kind: element.getAttribute('data-dlp-redacted') || 'CARD',
                last4: element.getAttribute('data-dlp-last4'),
              },
      },
    ];
  },

  renderHTML({ node }) {
    const last4 = node.attrs['last4'] as string | null;
    return [
      'span',
      {
        'data-dlp-redacted': String(node.attrs['kind'] ?? 'CARD'),
        ...(last4 ? { 'data-dlp-last4': last4 } : {}),
      },
      dlpCardPlaceholder(last4),
    ];
  },

  renderText({ node }) {
    return dlpCardPlaceholder(node.attrs['last4'] as string | null);
  },
});

/** Both nodes: add to every editor that can load stored HTML. */
export const DlpTokenExtensions = [DlpTokenNode, DlpRedactedNode];
