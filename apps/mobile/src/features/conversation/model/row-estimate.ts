import { getAttachmentMediaKind } from '@/src/components/attachments-viewer/utils/file-viewer';
import {
  estimateCharsPerLine,
  SPECIAL_SYSTEM_ROW_ESTIMATED_HEIGHT,
} from '@/src/features/chat/v2/paint/chatPaintSizing';
import type { ChatPaintRow, MediaPlaceholder } from '@/src/features/chat/v2/paint/chatPaint.types';
import { TEXT_STEPS } from '@/src/design-system/tokens';

import {
  CARD_UNDER_HEADER_OFFSET,
  CONTINUATION_TOP_OFFSET,
  FILE_CARD_MIN_HEIGHT,
  MESSAGE_AVATAR_SIZE,
  MESSAGE_BODY_CHAR_WIDTH,
  MESSAGE_GAP,
  MESSAGE_PADDING_X,
  MESSAGE_BODY_HORIZONTAL_CHROME,
  MESSAGE_BODY_LINE_HEIGHT,
  MESSAGE_EXTRAS_GAP,
  MESSAGE_PADDING_Y,
  PULL_REQUEST_TITLE_MAX_LINES,
  READ_MORE_BLOCK_HEIGHT,
  SYSTEM_EVENT_LINE_HEIGHT,
  SYSTEM_EVENT_PADDING_X,
  SYSTEM_EVENT_PADDING_Y,
} from '../constants/message-rows';
import { REACTION_CHIP_HEIGHT } from '../constants/reactions';
import { THREAD_STRIP_HEIGHT } from '../constants/conversation';
import { callCardHeight } from './call-card';
import { bodyPartsOf, chipsLink, estimateCodeBodyHeight, type BodyPart } from './code-block';
import { collapseOf } from './collapse';
import { isContinuationRow } from './grouping';
import { knownAspectRatio, photoGridLayout } from './photo-grid';
import { parsePullRequestUrl, pullRequestCardHeight } from './pull-request';
import { TICKET_CARD_HEIGHT } from './ticket-card';
import { lowerMeridiem } from './message-time';

export const MIN_ROW_HEIGHT = 56;
export const NAME_LINE_HEIGHT = TEXT_STEPS.h4.lineHeight;
const TEXT_LINE_HEIGHT = MESSAGE_BODY_LINE_HEIGHT;
export const LINK_PREVIEW_HEIGHT = 86;

/** How many lines `text` takes at `charsPerLine` characters a line. */
export function wrappedLineCount(text: string, charsPerLine: number): number {
  if (!text) return 0;
  return text
    .split(/\r?\n/)
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
}

/** The flat body's width on a given screen, and the characters a line of it holds. */
type FlatTextLayout = { bodyWidth: number; charsPerLine: number };

/**
 * A guess at a flat row's height, good enough to seed the list's item size:
 * the name line, the wrapped words (or the folded lines and "Read more" of a
 * long message), and a fixed amount per extra under them. A continuation of
 * `previous` has no name line and pulls up under it.
 *
 * Grouping is judged from the paint rows alone, with the channel list's own
 * rule (a thread strip starts and ends a block). Two facts the row knows are
 * not in a paint row: whether `previous` is a classic flow card and whether
 * this row shows a send status. Both only ever break a block, so the guess may
 * call a row a continuation that draws its header; the list measures it and
 * corrects.
 */
export function estimateFlatMessageHeight(
  row: ChatPaintRow,
  { bodyWidth, charsPerLine }: FlatTextLayout,
  previous?: ChatPaintRow,
): number {
  if (row.rowKind === 'SYSTEM' && !row.recordingPreview && !row.isTicketActivity) {
    return estimateSystemRowHeight(row, bodyWidth);
  }
  const continuation = isContinuationRow(previous, row);
  const text = (row.body?.plainText ?? row.plainPreviewText).trim();
  const reactionCount = row.reactionPreview?.totalCount ?? row.reactionSummaryCount;
  const replyCount = row.replyPreview?.count ?? row.replyCount;
  const parts = bodyPartsOf(row);

  const extras =
    estimateAttachmentsHeight(row.mediaPlaceholder, bodyWidth) +
    estimateCardsHeight(row, text.length > 0, parts) +
    (reactionCount > 0 ? REACTION_CHIP_HEIGHT + MESSAGE_EXTRAS_GAP : 0) +
    (replyCount > 0 ? THREAD_STRIP_HEIGHT + MESSAGE_EXTRAS_GAP : 0);

  const collapse = collapseOf(row, bodyWidth);
  const readMore = collapse.isCollapsible ? READ_MORE_BLOCK_HEIGHT : 0;
  // A body with code blocks or smart links is drawn in parts (see `ConversationMarkdownBody`), and so measured in them.
  const words = parts.some(part => part.kind !== 'prose')
    ? estimateCodeBodyHeight(
        parts,
        bodyWidth,
        collapse.isCollapsible ? collapse.collapsedLines : null,
      ) + readMore
    : collapse.isCollapsible
      ? collapse.collapsedLines * TEXT_LINE_HEIGHT + readMore
      : wrappedLineCount(text, charsPerLine) * TEXT_LINE_HEIGHT;

  const top = continuation ? CONTINUATION_TOP_OFFSET : MESSAGE_PADDING_Y;
  const nameLine = continuation ? 0 : NAME_LINE_HEIGHT;
  const height = top + MESSAGE_PADDING_Y + nameLine + words + extras;

  return continuation ? Math.max(TEXT_LINE_HEIGHT, height) : Math.max(MIN_ROW_HEIGHT, height);
}

/** The event line's `body-xs` glyphs, scaled from the body's. */
const EVENT_CHAR_WIDTH =
  (MESSAGE_BODY_CHAR_WIDTH * TEXT_STEPS['body-xs'].size) / TEXT_STEPS.body.size;

/**
 * A system row as the flat layout draws it (see `systemRowKind`): a call's
 * card in the body column, or a centred event line across the row. The paint
 * row does not carry the message's metadata, so a call is told by the taller
 * height the paint builder already gives a call (or a "not in this channel"
 * notice, which is a card of about the same size); a call is taken as ended
 * under its starter's header, the common case once the conversation is read and the
 * tallest of its cards. Rows `systemRowKind` leaves classic
 * (that notice, a flow card) get the same guess; the list measures each row
 * and corrects it.
 */
export function estimateSystemRowHeight(row: ChatPaintRow, bodyWidth: number): number {
  if (row.estimatedHeight >= SPECIAL_SYSTEM_ROW_ESTIMATED_HEIGHT) {
    return MESSAGE_PADDING_Y * 2 + callCardHeight('ended', true);
  }
  const text = `${(row.body?.plainText ?? row.plainPreviewText).trim()} · ${lowerMeridiem(row.timeLabel)}`;
  // The row's width less the event line's own inset, from the body column's.
  const rowWidth = bodyWidth + MESSAGE_AVATAR_SIZE + MESSAGE_GAP + MESSAGE_PADDING_X * 2;
  const lineWidth = rowWidth - SYSTEM_EVENT_PADDING_X * 2;
  const charsPerLine = Math.max(16, Math.floor(lineWidth / EVENT_CHAR_WIDTH));
  return (
    SYSTEM_EVENT_PADDING_Y * 2 + wrappedLineCount(text, charsPerLine) * SYSTEM_EVENT_LINE_HEIGHT
  );
}

/**
 * The attachments under the words, each with the gap above it: the photo grid
 * at the size it will draw (the first photo's shape is all the row knows), then
 * a file card per file.
 */
function estimateAttachmentsHeight(
  placeholder: MediaPlaceholder | null,
  bodyWidth: number,
): number {
  if (!placeholder) return 0;
  const mediaCount = placeholder.attachments.filter(
    attachment => getAttachmentMediaKind(attachment.mimetype, attachment.originalFilename) != null,
  ).length;
  const fileCount = placeholder.attachments.length - mediaCount;
  // The paint row's ratio is the first photo's or video's, as the grid reads it; read with the grid's rule.
  const grid = photoGridLayout(
    mediaCount,
    knownAspectRatio(placeholder.aspectRatio),
    bodyWidth,
  ).height;
  return (
    (mediaCount > 0 ? grid + MESSAGE_EXTRAS_GAP : 0) +
    fileCount * (FILE_CARD_MIN_HEIGHT + MESSAGE_EXTRAS_GAP)
  );
}

/**
 * The cards under the words: a ticket (right under the header, 2 lower than
 * words would sit, when there are no words, as on a ticket row), and a
 * link's pull request card or preview, unless the words chip that link.
 * The paint row does not say whether a message is a forward or a Flow card,
 * whose words draw no chips, so such a row's card is missed here and the
 * list corrects it when measured.
 */
export function estimateCardsHeight(
  row: ChatPaintRow,
  hasWords: boolean,
  parts: readonly BodyPart[] = bodyPartsOf(row),
): number {
  // A ticket's title is one line however long, so its card is always the same height.
  const ticket = row.ticketPreview
    ? TICKET_CARD_HEIGHT + (hasWords ? MESSAGE_EXTRAS_GAP : CARD_UNDER_HEADER_OFFSET)
    : 0;
  if (!row.linkPreview || chipsLink(parts, row.linkPreview.url)) return ticket;
  const pullRequest = parsePullRequestUrl(row.linkPreview.url);
  // The title the card shows arrives with the page's metadata, after this guess; two lines is the common case.
  const link = pullRequest
    ? pullRequestCardHeight(PULL_REQUEST_TITLE_MAX_LINES)
    : LINK_PREVIEW_HEIGHT;
  return ticket + link + MESSAGE_EXTRAS_GAP;
}

let lastLayout: { windowWidth: number; layout: FlatTextLayout } | null = null;

/** The flat body's layout on a screen `windowWidth` wide, worked out once per width. */
export function flatTextLayout(windowWidth: number): FlatTextLayout {
  if (lastLayout?.windowWidth !== windowWidth) {
    const bodyWidth = flatBodyWidth(windowWidth);
    lastLayout = {
      windowWidth,
      layout: { bodyWidth, charsPerLine: estimateCharsPerLine(bodyWidth) },
    };
  }
  return lastLayout.layout;
}

/** The flat body's width on a screen `windowWidth` wide. */
export function flatBodyWidth(windowWidth: number): number {
  return windowWidth - MESSAGE_BODY_HORIZONTAL_CHROME;
}
