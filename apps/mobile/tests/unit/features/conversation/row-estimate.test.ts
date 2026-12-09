import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CARD_UNDER_HEADER_OFFSET,
  COLLAPSED_LINES,
  CONTINUATION_TOP_OFFSET as CONTINUATION_TOP,
  FILE_CARD_MIN_HEIGHT as FILE_CARD,
  MESSAGE_BODY_HORIZONTAL_CHROME,
  MESSAGE_BODY_LINE_HEIGHT as LINE,
  MESSAGE_EXTRAS_GAP as GAP,
  MESSAGE_PADDING_Y as PAD,
  PULL_REQUEST_TITLE_MAX_LINES,
  READ_MORE_BLOCK_HEIGHT as READ_MORE,
  SMART_LINK_GAP,
  SMART_LINK_HEIGHT,
  SYSTEM_EVENT_LINE_HEIGHT as EVENT_LINE,
  SYSTEM_EVENT_PADDING_Y as EVENT_PAD,
} from '@/src/features/conversation/constants/message-rows';
import { REACTION_CHIP_HEIGHT as CHIPS } from '@/src/features/conversation/constants/reactions';
import { THREAD_STRIP_HEIGHT as STRIP } from '@/src/features/conversation/constants/conversation';
import { SPECIAL_SYSTEM_ROW_ESTIMATED_HEIGHT as SPECIAL_SYSTEM } from '@/src/features/chat/v2/paint/chatPaintSizing';
import { pullRequestCardHeight } from '@/src/features/conversation/model/pull-request';
import { photoGridLayout } from '@/src/features/conversation/model/photo-grid';
import {
  LINK_PREVIEW_HEIGHT as LINK_PREVIEW,
  MIN_ROW_HEIGHT as MIN_ROW,
  NAME_LINE_HEIGHT as NAME_LINE,
  estimateCardsHeight,
  estimateFlatMessageHeight,
  estimateSystemRowHeight,
  flatBodyWidth,
  flatTextLayout,
  wrappedLineCount,
} from '@/src/features/conversation/model/row-estimate';
import { callCardHeight } from '@/src/features/conversation/model/call-card';
import { TICKET_CARD_HEIGHT } from '@/src/features/conversation/model/ticket-card';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

const row = (overrides: Partial<ChatPaintRow>): ChatPaintRow => {
  const text = overrides.plainPreviewText ?? '';
  return {
    rowKind: 'OTHER_USER',
    senderPaintModel: { senderId: 'u1' },
    plainPreviewText: text,
    body: { markdown: text, plainText: text },
    reactionSummaryCount: 0,
    replyCount: 0,
    replyPreview: null,
    reactionPreview: null,
    mediaPlaceholder: null,
    ticketPreview: null,
    linkPreview: null,
    ...overrides,
  } as ChatPaintRow;
};

const layout = { bodyWidth: 300, charsPerLine: 40 };
const SHORT = PAD + PAD + NAME_LINE + LINE;

describe('wrappedLineCount', () => {
  it('counts explicit and wrapped lines', () => {
    assert.equal(wrappedLineCount('', 10), 0);
    assert.equal(wrappedLineCount('abc', 10), 1);
    assert.equal(wrappedLineCount('a'.repeat(25), 10), 3);
    assert.equal(wrappedLineCount('a\n\nb', 10), 3);
  });
});

describe('flatBodyWidth / flatTextLayout', () => {
  it('leaves the row chrome beside the body', () => {
    assert.equal(flatBodyWidth(393) + MESSAGE_BODY_HORIZONTAL_CHROME, 393);
  });

  it('measures lines at the body width, fitting more characters on a wider screen', () => {
    const narrow = flatTextLayout(320);
    const wide = flatTextLayout(430);
    assert.equal(narrow.bodyWidth, flatBodyWidth(320));
    assert.ok(narrow.charsPerLine > 0);
    assert.ok(wide.charsPerLine > narrow.charsPerLine);
  });
});

describe('estimateFlatMessageHeight', () => {
  it('never goes below the minimum', () => {
    assert.equal(estimateFlatMessageHeight(row({ plainPreviewText: '' }), layout), MIN_ROW);
  });

  it('adds padding, the name line and one text line to a short message', () => {
    assert.equal(estimateFlatMessageHeight(row({ plainPreviewText: 'hi' }), layout), SHORT);
  });

  it('grows with the wrapped text', () => {
    const short = estimateFlatMessageHeight(row({ plainPreviewText: 'a'.repeat(40) }), layout);
    const long = estimateFlatMessageHeight(row({ plainPreviewText: 'a'.repeat(120) }), layout);
    assert.equal(long - short, 2 * LINE);
  });

  it('adds room for reactions and a thread', () => {
    const plain = estimateFlatMessageHeight(row({ plainPreviewText: 'hi' }), layout);
    const busy = estimateFlatMessageHeight(
      row({ plainPreviewText: 'hi', reactionSummaryCount: 2, replyCount: 3 }),
      layout,
    );
    assert.equal(busy - plain, CHIPS + GAP + STRIP + GAP);
  });

  it('measures a body with code by its parts, the block at its folded frame', () => {
    const code = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const withCode = row({ plainPreviewText: `look:\n\n\`\`\`ts\n${code}\n\`\`\`` });
    // Padding 12 + 12, the 20 name line, one 22 line of words, 4, then the frame: 40, 256, 4.
    assert.equal(estimateFlatMessageHeight(withCode, layout), 12 + 12 + 20 + 22 + 4 + 40 + 256 + 4);
  });
});

describe('estimateFlatMessageHeight for a continuation', () => {
  const sender = { senderId: 'u1' } as ChatPaintRow['senderPaintModel'];
  const previous = row({ createdAt: 1_000_000, senderPaintModel: sender });
  const next = row({ createdAt: 1_060_000, senderPaintModel: sender, plainPreviewText: 'hi' });

  it('drops the name line and pulls up under the row above', () => {
    assert.equal(estimateFlatMessageHeight(next, layout, previous), CONTINUATION_TOP + PAD + LINE);
    assert.equal(estimateFlatMessageHeight(next, layout), SHORT);
  });

  it('keeps the name line under a row the flat layout does not restyle', () => {
    const recording = { ...previous, recordingPreview: {} as never };
    assert.equal(estimateFlatMessageHeight(next, layout, recording), SHORT);
  });
});

describe('estimateFlatMessageHeight for a long message', () => {
  it('reserves the folded lines and Read more, not the whole text', () => {
    const long = row({ plainPreviewText: 'word '.repeat(400).trim() });
    assert.equal(
      estimateFlatMessageHeight(long, layout),
      PAD + PAD + NAME_LINE + COLLAPSED_LINES * LINE + READ_MORE,
    );
  });
});

describe('estimateFlatMessageHeight for attachments', () => {
  const attachment = (id: string, mimetype: string, originalFilename: string) => ({
    id,
    mimetype,
    originalFilename,
  });
  const withAttachments = (
    attachments: ReturnType<typeof attachment>[],
    aspectRatio: number | null,
  ): ChatPaintRow =>
    row({
      plainPreviewText: 'hi',
      mediaPlaceholder: { attachments, aspectRatio } as ChatPaintRow['mediaPlaceholder'],
    });
  const plain = estimateFlatMessageHeight(row({ plainPreviewText: 'hi' }), layout);
  const gridHeight = (count: number, aspectRatio: number | null): number =>
    photoGridLayout(count, aspectRatio, layout.bodyWidth).height;

  it('reserves the photo grid at the size it draws', () => {
    const wide = withAttachments([attachment('a', 'image/png', 'a.png')], 1.6);
    assert.equal(estimateFlatMessageHeight(wide, layout) - plain, gridHeight(1, 1.6) + GAP);
    const four = withAttachments(
      ['a', 'b', 'c', 'd', 'e'].map(id => attachment(id, 'image/jpeg', `${id}.jpg`)),
      null,
    );
    assert.equal(estimateFlatMessageHeight(four, layout) - plain, gridHeight(5, null) + GAP);
  });

  it('lays out a photo with a zero side at the unknown shape, as the grid does', () => {
    const photo = [attachment('a', 'image/png', 'a.png')];
    assert.equal(
      estimateFlatMessageHeight(withAttachments(photo, 0), layout),
      estimateFlatMessageHeight(withAttachments(photo, null), layout),
    );
  });

  it('adds a file card per file under the grid', () => {
    const mixed = withAttachments(
      [
        attachment('a', 'image/png', 'a.png'),
        attachment('b', 'application/pdf', 'b.pdf'),
        attachment('c', 'text/csv', 'c.csv'),
      ],
      0.5,
    );
    assert.equal(
      estimateFlatMessageHeight(mixed, layout) - plain,
      gridHeight(1, 0.5) + GAP + 2 * (FILE_CARD + GAP),
    );
  });
});

describe('estimateCardsHeight', () => {
  const ticket = {
    ticketId: 'XYN-1',
    title: 'short',
    description: null,
    statusLabel: 'To do',
    priority: null,
  };
  const link = (url: string): ChatPaintRow['linkPreview'] => ({
    url,
    host: 'github.com',
    title: 'github.com',
    description: null,
  });

  it('puts a ticket card right under the header of a row with no words', () => {
    const card = TICKET_CARD_HEIGHT;
    assert.equal(
      estimateCardsHeight(row({ ticketPreview: ticket }), false),
      card + CARD_UNDER_HEADER_OFFSET,
    );
    assert.equal(estimateCardsHeight(row({ ticketPreview: ticket }), true), card + GAP);
  });

  it('sizes a pull request link as its card and any other link as the preview', () => {
    const pr = row({ linkPreview: link('https://github.com/a/b/pull/1') });
    assert.equal(
      estimateCardsHeight(pr, true),
      pullRequestCardHeight(PULL_REQUEST_TITLE_MAX_LINES) + GAP,
    );
    const other = row({ linkPreview: link('https://example.com') });
    assert.equal(estimateCardsHeight(other, true), LINK_PREVIEW + GAP);
  });

  it('drops the card of a link the words draw as a chip, but not of a link alone', () => {
    const url = 'https://github.com/a/b/pull/1';
    const chipped = row({ plainPreviewText: `Fix is up: ${url}`, linkPreview: link(url) });
    assert.equal(estimateCardsHeight(chipped, true), 0);
    const alone = row({ plainPreviewText: url, linkPreview: link(url) });
    assert.equal(
      estimateCardsHeight(alone, true),
      pullRequestCardHeight(PULL_REQUEST_TITLE_MAX_LINES) + GAP,
    );
  });
});

describe('a body with smart links', () => {
  // Figma's body is 317 wide (a 393 screen).
  const figma = { bodyWidth: 317, charsPerLine: 40 };

  it('measures a chip line at the chip, 6 from the words under it', () => {
    const text = 'Fix is up: https://github.com/a/b/pull/1\nOne line, but it touches refunds.';
    assert.equal(
      estimateFlatMessageHeight(row({ plainPreviewText: text }), figma),
      PAD + PAD + NAME_LINE + SMART_LINK_HEIGHT + SMART_LINK_GAP + LINE,
    );
  });
});

describe('estimateSystemRowHeight', () => {
  const system = (text: string, estimatedHeight: number): ChatPaintRow =>
    row({ rowKind: 'SYSTEM', plainPreviewText: text, timeLabel: '10:04 AM', estimatedHeight });
  const PLAIN = SPECIAL_SYSTEM - 1;

  it('sizes a notice as its centred event line', () => {
    assert.equal(
      estimateSystemRowHeight(system('Meera joined the channel', PLAIN), 300),
      EVENT_PAD * 2 + EVENT_LINE,
    );
    assert.equal(
      estimateFlatMessageHeight(system('Meera joined', PLAIN), layout),
      EVENT_PAD * 2 + EVENT_LINE,
    );
  });

  it('wraps a long notice', () => {
    assert.equal(
      estimateSystemRowHeight(system('a'.repeat(80), PLAIN), 300),
      EVENT_PAD * 2 + EVENT_LINE * 2,
    );
  });

  it('sizes a call, which the paint builder already makes taller, as its ended card', () => {
    assert.equal(
      estimateSystemRowHeight(system('Arjun started a call', SPECIAL_SYSTEM), 300),
      PAD * 2 + callCardHeight('ended', true),
    );
  });
});
