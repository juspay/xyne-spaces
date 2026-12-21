import { ChannelScopeType } from '@xyne/shared';

import { MESSAGE_META_CHAR_WIDTH } from '../constants/message-rows';

export type ConversationKind = 'channel' | 'dm' | 'group';

export function conversationKindOf(scopeType: string | null | undefined): ConversationKind {
  if (scopeType === ChannelScopeType.DM) return 'dm';
  if (scopeType === ChannelScopeType.GROUP_DM) return 'group';
  return 'channel';
}

/**
 * A channel reads "#name", or just "name" when it is private (its lock stands
 * in for the "#"); people and group chats read as their own name.
 */
export function conversationTitle(name: string, kind: ConversationKind, isPrivate = false): string {
  return kind === 'channel' && !isPrivate ? `#${name}` : name;
}

/** "Priya" from "Priya Raghavan"; empty for a blank name. */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/**
 * The typing bar's placeholder: "Message #channel", "Message Priya" (first
 * name), the group's name, or a note to self in your own DM.
 */
export function composerPlaceholder(
  name: string,
  kind: ConversationKind,
  options: { isPrivate?: boolean; isSelfDm?: boolean } = {},
): string {
  if (kind === 'dm' && options.isSelfDm) return 'Jot something down';
  const target =
    kind === 'dm' ? firstNameOf(name) : conversationTitle(name, kind, options.isPrivate);
  return `Message ${target}`;
}

/**
 * The thread reply's "Also send to …" choice: the channel by name once it is
 * known, and a person or group chat as the conversation it belongs to.
 */
export function alsoSendLabel(name: string, kind: ConversationKind): string {
  if (kind !== 'channel') return 'Also send to conversation';
  const trimmed = name.trim();
  return trimmed ? `Also send to #${trimmed}` : 'Also send to channel';
}

/**
 * Estimated widths, in points at font scale 1, of Inter's glyphs: the `h4`
 * name in semibold and the `body-xs` time. A little over the real widths, so a
 * part judged to fit does.
 */
const NAME_NARROW = new Set(" .,:;'!|-()[]ijlI");
const NAME_SLIM = new Set('frt1');
const NAME_WIDE = new Set('mwMW@');

/** Semibold draws a little wider than the medium these widths were taken from. */
const SEMIBOLD_WIDTH = 1.04;

function nameGlyphWidth(char: string): number {
  if (NAME_NARROW.has(char)) return 5;
  if (NAME_SLIM.has(char)) return 6.4;
  if (NAME_WIDE.has(char)) return 14;
  if (char >= 'A' && char <= 'Z') return 11;
  if (char >= '0' && char <= '9') return 9.6;
  if (char === '…') return 12;
  // Lowercase, and wider than Latin for anything else (accents, CJK, emoji).
  return char.charCodeAt(0) < 128 ? 9 : 16;
}

/** How wide a run of name text draws at `fontScale`. */
export function nameTextWidth(text: string, fontScale = 1): number {
  let width = 0;
  for (const char of text) width += nameGlyphWidth(char);
  return width * SEMIBOLD_WIDTH * fontScale;
}

/** How wide the header's time draws at `fontScale`. */
export function metaTextWidth(text: string, fontScale = 1): number {
  return Array.from(text).length * MESSAGE_META_CHAR_WIDTH * fontScale;
}

/** The text cut to `width` with "…" when it is wider; whole characters, so an emoji stays whole. */
export function clipToWidth(text: string, width: number, fontScale = 1): string {
  if (nameTextWidth(text, fontScale) <= width) return text;
  const room = width - nameTextWidth('…', fontScale);
  let kept = '';
  for (const char of text) {
    if (nameTextWidth(kept + char, fontScale) > room) break;
    kept += char;
  }
  return `${kept.trimEnd()}…`;
}

export type HeaderNameLines = {
  /** The words on the first line, before the time. */
  first: string;
  /** The rest of the name for the second line, cut with "…" if it would run past it. */
  rest: string;
  /** Whether the tags (AGENT, marks) go on the second line rather than after `first`. */
  tagsOnSecondLine: boolean;
};

/**
 * A message header's name in two lines around its time: as many whole words
 * as fit before the time on the first line, broken at a space or after a
 * hyphen (a word too long for the line is broken where it fills it),
 * the rest across the full width under it, then the tags after the name's last
 * word, on the first line when they fit there.
 */
export function splitHeaderName({
  name,
  firstRoom,
  restRoom,
  tagsWidth,
  fontScale = 1,
}: {
  name: string;
  /** The first line's room for the name: the body width less the time and its gap. */
  firstRoom: number;
  /** The second line's room: the body width. */
  restRoom: number;
  /** What the tags after the name take, their gaps included; 0 without any. */
  tagsWidth: number;
  fontScale?: number;
}): HeaderNameLines {
  const width = (text: string): number => nameTextWidth(text, fontScale);
  if (width(name) + tagsWidth <= firstRoom) {
    return { first: name, rest: '', tagsOnSecondLine: false };
  }
  if (width(name) <= firstRoom) return { first: name, rest: '', tagsOnSecondLine: true };

  // Breaks where text wrapping would: at a space, or after a hyphen.
  let first = '';
  for (const piece of name.match(/\s+|[^\s-]+-?|-/g) ?? []) {
    const next = first + piece;
    if (width(next.trimEnd()) > firstRoom) break;
    first = next;
  }
  first = first.trimEnd();
  if (!first) {
    // One word wider than the line: as much of it as fits, the rest under it.
    for (const char of name) {
      if (width(first + char) > firstRoom) break;
      first += char;
    }
  }
  const rest = clipToWidth(name.slice(first.length).trimStart(), restRoom - tagsWidth, fontScale);
  return { first, rest, tagsOnSecondLine: true };
}
