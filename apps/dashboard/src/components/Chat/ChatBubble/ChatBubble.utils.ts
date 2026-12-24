import type { PartialBlock } from '@blocknote/core';

export const convertHtmlToBlocks = async (html: string): Promise<PartialBlock[]> => {
  const { BlockNoteEditor } = await import('@blocknote/core');
  try {
    const editor = BlockNoteEditor.create();
    const blocks = editor.tryParseHTMLToBlocks(html);
    return blocks;
  } catch {
    // Fallback to empty paragraph if conversion fails
    return [{ type: 'paragraph', content: [] }];
  }
};

/**
 * A touch that must not start the message's long-press (actions drawer): one inside an element marked
 * `data-prevent-drawer`, or outside the bubble's own DOM (a viewer or popup portalled to `<body>` still
 * bubbles its React events up to the bubble). Chart bars and icons are SVG elements, not
 * `HTMLElement`s, so the target is tested as an `Element`.
 */
export const isTouchOutsideLongPress = (
  target: EventTarget | null,
  bubble: HTMLElement | null,
): boolean =>
  target instanceof Element &&
  (target.closest('[data-prevent-drawer="true"]') !== null || !bubble?.contains(target));
