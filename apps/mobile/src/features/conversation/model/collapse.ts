import {
  getLongMessageCollapseModel,
  LONG_MESSAGE_LINE_BUFFER,
  shouldCollapseMessageBody,
} from '@/src/features/chat/v2/components/conversation-composer/utils/longMessageCollapse';
import type {
  ChatPaintCollapseModel,
  ChatPaintRow,
} from '@/src/features/chat/v2/paint/chatPaint.types';

import { COLLAPSED_LINES, MESSAGE_BODY_CHAR_WIDTH } from '../constants/message-rows';
import {
  bodyPartsOf,
  partLineCount,
  proseLineCount,
  splitBodyParts,
  type BodyPart,
} from './code-block';

const NOT_COLLAPSIBLE: ChatPaintCollapseModel = {
  isCollapsible: false,
  collapsedLines: COLLAPSED_LINES,
};

/**
 * Whether a flat body folds, by the chat's own long-message rules but at the
 * flat layout's 11 lines and measured at the flat body's width. Both the row
 * and its size estimate read this, so they agree on the folded height.
 *
 * A body drawn in parts (code blocks, smart link lines) folds on its words
 * alone, by the same line count the fold walks (`foldBodyParts`), and only
 * when it runs past the fold by the chat's buffer, so a fold always hides
 * something. A long block alone never folds the message: it folds on its own.
 * A caller that has the body's parts already passes them.
 */
export function flatCollapse(
  row: ChatPaintRow,
  bodyWidth: number,
  parts: readonly BodyPart[] = splitBodyParts(row.body.markdown),
): ChatPaintCollapseModel {
  if (row.isDeleted || !row.body.plainText.trim()) return NOT_COLLAPSIBLE;
  if (parts.some(part => part.kind !== 'prose')) {
    const lineCount = (markdown: string): number => proseLineCount(markdown, bodyWidth);
    const lines = parts.reduce((total, part) => total + partLineCount(part, lineCount), 0);
    return {
      isCollapsible: lines >= COLLAPSED_LINES + LONG_MESSAGE_LINE_BUFFER,
      collapsedLines: COLLAPSED_LINES,
    };
  }
  const model = getLongMessageCollapseModel({
    markdown: row.body.markdown,
    maxWidth: bodyWidth,
    charWidth: MESSAGE_BODY_CHAR_WIDTH,
    collapsedLines: COLLAPSED_LINES,
  });
  return {
    isCollapsible: shouldCollapseMessageBody(model, row.rowKind),
    collapsedLines: COLLAPSED_LINES,
  };
}

// Per paint row, by the width and the parts it was split into (see `bodyPartsOf`).
const collapseByPaint = new WeakMap<ChatPaintRow, Map<string, ChatPaintCollapseModel>>();

/**
 * `flatCollapse` of a paint row at `bodyWidth`, over its parts as `bodyPartsOf`
 * splits them, worked out once per row and width for the row and its estimate.
 */
export function collapseOf(
  row: ChatPaintRow,
  bodyWidth: number,
  chips = true,
): ChatPaintCollapseModel {
  let byWidth = collapseByPaint.get(row);
  if (!byWidth) {
    byWidth = new Map();
    collapseByPaint.set(row, byWidth);
  }
  const key = `${chips ? 'chips' : 'fences'}:${bodyWidth}`;
  let collapse = byWidth.get(key);
  if (!collapse) {
    collapse = flatCollapse(row, bodyWidth, bodyPartsOf(row, chips));
    byWidth.set(key, collapse);
  }
  return collapse;
}
