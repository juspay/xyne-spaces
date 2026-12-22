import { ChannelScopeType } from '@xyne/shared';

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
 * Where a thread lives, under its reply count: "in #channel" (or the private
 * channel's name), "with Priya Raghavan" for a DM or a group, and "in your
 * notes" for your own DM, so a person never reads like a channel.
 */
export function threadPlaceLabel(
  name: string,
  kind: ConversationKind,
  options: { isPrivate?: boolean; isSelfDm?: boolean } = {},
): string {
  if (kind === 'dm' && options.isSelfDm) return 'in your notes';
  if (kind === 'channel') return `in ${conversationTitle(name, kind, options.isPrivate)}`;
  return `with ${name}`;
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
