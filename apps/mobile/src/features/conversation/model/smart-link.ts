import {
  hasBlockMarkdown,
  parseInlineRich,
  type InlineNode,
} from '@/src/features/chat/v2/components/conversation-composer/utils/parseInlineRich';
import { parseTicketDeepLinkCore } from '@/src/utils/messageDeepLinkCore';

import {
  MESSAGE_BODY_CHAR_WIDTH,
  MESSAGE_BODY_LINE_HEIGHT,
  SMART_LINK_DETAIL_TEXT_STYLE,
  SMART_LINK_ESTIMATED_WIDTH,
  SMART_LINK_GAP,
  SMART_LINK_HEIGHT,
  SMART_LINK_ICON_SIZE,
  SMART_LINK_LINE_MAX_CHARS,
  SMART_LINK_NAME_CHAR_WIDTH,
  SMART_LINK_STYLE,
} from '../constants/message-rows';
import { pullRequestOf, type PullRequestRef } from './pull-request';

/** A link the words draw as a chip (Figma "Embeds"): a ticket, a pull request or a Figma design. */
export type SmartLink =
  | { kind: 'ticket'; url: string; ticketId: string }
  | { kind: 'pullRequest'; url: string; pullRequest: PullRequestRef }
  | { kind: 'figma'; url: string; fileName: string };

export type SmartLinkSegment =
  { kind: 'text'; markdown: string } | { kind: 'link'; link: SmartLink };

/** A run of words, or one line of words with its links as chips. */
export type SmartLinkPart =
  { kind: 'prose'; markdown: string } | { kind: 'links'; segments: SmartLinkSegment[] };

const FIGMA_HOSTS = new Set(['figma.com', 'www.figma.com']);
// A branch's link puts `branch/<key>` between the file's key and its name.
const FIGMA_PATH = /^\/(?:design|file)\/[^/]+(?:\/branch\/[^/]+)?(?:\/([^/?#]+))?/;
/** Hebrew and Arabic: a right-to-left line would lay its words and chips out of order. */
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
/** Emphasis a line could open or close for the next or last one. */
const EMPHASIS_MARKS = ['**', '__', '~~'] as const;
// The marks that wrap or end a link (`<url>`, `(url)`, `url.`): the chip
// stands for them, so they are not drawn beside it.
const OPENS_LINK = /[(<[{"'“‘]+$/u;
const CLOSES_LINK = /^[)>\]}"'”’.,;:!?]+/u;

/**
 * The chip a link is, or null for any other link. A ticket is the
 * dashboard's share link (`/chat/dir/<channel>/<conversation>/<ticket>`) on
 * any https host, as the row estimate cannot read the app's origin; the chip
 * shows the ticket only from a trusted one (see `TicketChip`).
 */
export function smartLinkOf(url: string): SmartLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const pullRequest = pullRequestOf(parsed);
  if (pullRequest) return { kind: 'pullRequest', url, pullRequest };
  if (FIGMA_HOSTS.has(parsed.hostname.toLowerCase())) {
    const match = FIGMA_PATH.exec(parsed.pathname);
    return match ? { kind: 'figma', url, fileName: figmaFileName(match[1]) } : null;
  }
  const ticket = parseTicketDeepLinkCore(url, new Set([parsed.origin]));
  return ticket ? { kind: 'ticket', url, ticketId: ticket.ticketId } : null;
}

/** Figma names a file in its link as a slug ("Checkout-v2"); without one it is just "Figma". */
function figmaFileName(slug: string | undefined): string {
  if (!slug) return 'Figma';
  try {
    return decodeURIComponent(slug).replace(/-/g, ' ').trim() || 'Figma';
  } catch {
    return slug;
  }
}

/**
 * A run of words with each line that carries a smart link split out, its
 * words and chips in order. Only a link that shows its own address (a bare
 * URL, or `[url](url)`) at the top level of the line is a chip; one with its
 * own words, in emphasis or in inline code stays a link, as do the links
 * of a line longer than about a row, a right-to-left line and a line inside
 * emphasis. A run with block markdown (a list, quote, heading) is left whole
 * for the shared renderer.
 */
export function splitSmartLinks(markdown: string): SmartLinkPart[] {
  if (!markdown.includes('http') || hasBlockMarkdown(markdown))
    return [{ kind: 'prose', markdown }];
  const parts: SmartLinkPart[] = [];
  let prose: string[] = [];
  const pushProse = (): void => {
    const text = prose
      .join('\n')
      .replace(/^(?:[ \t]*\n)+/, '')
      .replace(/(?:\n[ \t]*)+$/, '');
    if (text.trim()) parts.push({ kind: 'prose', markdown: text });
    prose = [];
  };
  for (const line of markdown.split('\n')) {
    const segments = lineSegments(line);
    if (!segments) {
      prose.push(line);
      continue;
    }
    pushProse();
    parts.push({ kind: 'links', segments });
  }
  pushProse();
  return parts;
}

const plainText = (nodes: readonly InlineNode[]): string =>
  nodes
    .map(node =>
      'text' in node ? node.text : node.type === 'mention' ? node.label : plainText(node.children),
    )
    .join('');

function lineSegments(line: string): SmartLinkSegment[] | null {
  if (RTL.test(line)) return null;
  const nodes = parseInlineRich(line);
  const links = nodes.flatMap(node => {
    const link = node.type === 'link' && plainText(node.children) === node.href;
    const smart = link ? smartLinkOf(node.href) : null;
    return smart ? [smart] : [];
  });
  if (links.length === 0) return null;
  const words = links.reduce((text, link) => text.split(link.url).join(' '), line);
  if (EMPHASIS_MARKS.some(mark => words.split(mark).length % 2 === 0)) return null;

  const segments: SmartLinkSegment[] = [];
  const pushText = (text: string): void => {
    if (text.trim()) segments.push({ kind: 'text', markdown: text.trim() });
  };
  let rest = line;
  for (const link of links) {
    const at = rest.indexOf(link.url);
    if (at < 0) return null;
    const bracketed = `[${link.url}](${link.url})`;
    const start = at > 0 && rest.startsWith(bracketed, at - 1) ? at - 1 : at;
    pushText(rest.slice(0, start));
    segments.push({ kind: 'link', link });
    rest = rest.slice(start === at ? at + link.url.length : start + bracketed.length);
  }
  pushText(rest);

  // A cut through inline code or a label (the same address seen earlier)
  // leaves stray marks in the words, so such a line keeps its plain links.
  const squash = (text: string): string => text.replace(/\s+/g, '');
  const wordsOf = (segment: SmartLinkSegment): string =>
    segment.kind === 'link' ? '' : plainText(parseInlineRich(segment.markdown));
  const drawn = segments
    .map(segment => (segment.kind === 'link' ? segment.link.url : wordsOf(segment)))
    .join('');
  if (squash(drawn) !== squash(plainText(nodes))) return null;
  if (segments.map(wordsOf).join(' ').length > SMART_LINK_LINE_MAX_CHARS) return null;
  return segments.flatMap<SmartLinkSegment>((segment, index) => {
    if (segment.kind === 'link') return [segment];
    let { markdown } = segment;
    if (segments[index + 1]?.kind === 'link') markdown = markdown.replace(OPENS_LINK, '');
    if (segments[index - 1]?.kind === 'link') markdown = markdown.replace(CLOSES_LINK, '');
    markdown = markdown.trim();
    return markdown ? [{ kind: 'text', markdown }] : [];
  });
}

/**
 * A chip line's height: its words and chips wrap 6 apart, a row as tall as
 * its tallest (a chip is 26, a line of words 22), and words wider than the
 * row wrap inside their own box. A chip is taken by what its link tells
 * (see `chipWidth`), as its words load after this guess.
 */
export function smartLinkLineHeight(
  segments: readonly SmartLinkSegment[],
  bodyWidth: number,
): number {
  let height = 0;
  let rowWidth = 0;
  let rowHeight = 0;
  for (const segment of segments) {
    const width =
      segment.kind === 'link'
        ? chipWidth(segment.link)
        : segment.markdown.length * MESSAGE_BODY_CHAR_WIDTH;
    const itemWidth = Math.min(width, bodyWidth);
    const itemHeight =
      segment.kind === 'link'
        ? SMART_LINK_HEIGHT
        : Math.ceil(width / bodyWidth) * MESSAGE_BODY_LINE_HEIGHT;
    if (rowWidth > 0 && rowWidth + SMART_LINK_GAP + itemWidth > bodyWidth) {
      height += rowHeight + SMART_LINK_GAP;
      rowWidth = 0;
      rowHeight = 0;
    }
    rowWidth += (rowWidth > 0 ? SMART_LINK_GAP : 0) + itemWidth;
    rowHeight = Math.max(rowHeight, itemHeight);
  }
  return height + rowHeight;
}

const CHIP_FRAME =
  SMART_LINK_STYLE.paddingLeft +
  SMART_LINK_STYLE.paddingRight +
  SMART_LINK_ICON_SIZE +
  SMART_LINK_GAP;

/**
 * A chip's width before its words load: a pull request's number and a full
 * title, a design's name (it has no title), a ticket at Figma's widest.
 */
function chipWidth(link: SmartLink): number {
  switch (link.kind) {
    case 'pullRequest':
      return (
        CHIP_FRAME +
        `#${link.pullRequest.number}`.length * SMART_LINK_NAME_CHAR_WIDTH +
        SMART_LINK_GAP +
        SMART_LINK_DETAIL_TEXT_STYLE.maxWidth
      );
    case 'figma':
      return Math.min(
        SMART_LINK_ESTIMATED_WIDTH,
        CHIP_FRAME + link.fileName.length * SMART_LINK_NAME_CHAR_WIDTH,
      );
    case 'ticket':
      return SMART_LINK_ESTIMATED_WIDTH;
  }
}
