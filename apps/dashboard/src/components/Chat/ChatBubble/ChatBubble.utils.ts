import type { PartialBlock } from '@blocknote/core';

export const convertHtmlToBlocks = async (html: string): Promise<PartialBlock[]> => {
  try {
    const { BlockNoteEditor } = await import('@blocknote/core');
    const editor = BlockNoteEditor.create();
    const blocks = editor.tryParseHTMLToBlocks(html);
    return blocks;
  } catch {
    // Fallback to empty paragraph if conversion fails
    return [{ type: 'paragraph', content: [] }];
  }
};
