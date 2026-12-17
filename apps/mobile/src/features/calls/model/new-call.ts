import { getPreviewParticipantUserIds } from '@/src/components/call-log/callHistoryItem.utils';

/** Someone to call: a person, or everyone in a public channel. */
export type Callee = { kind: 'person'; id: string } | { kind: 'channel'; id: string };

/** The least of a call the recents need. */
type PastCall = {
  channelId?: string | null;
  participantPreviewUserIds?: unknown;
};

/**
 * Who you called or were called by lately, newest first, each once: a public
 * channel's call gives the channel, any other call the people on it.
 *
 * `calls` is the history newest first, as the Calls tab loads it.
 */
export function recentCallees(
  calls: readonly PastCall[],
  selfId: string | undefined,
  isPublicChannel: (channelId: string) => boolean,
  limit = 8,
): Callee[] {
  const out: Callee[] = [];
  const seen = new Set<string>();
  const add = (callee: Callee): void => {
    const key = `${callee.kind}:${callee.id}`;
    if (seen.has(key) || out.length >= limit) return;
    seen.add(key);
    out.push(callee);
  };

  for (const call of calls) {
    if (out.length >= limit) break;
    if (call.channelId && isPublicChannel(call.channelId)) {
      add({ kind: 'channel', id: call.channelId });
      continue;
    }
    for (const userId of getPreviewParticipantUserIds(call.participantPreviewUserIds, selfId)) {
      add({ kind: 'person', id: userId });
    }
  }
  return out;
}

/**
 * A new call rings people or one channel, never both: the backend starts it in
 * the channel, or in your DM or group DM with the people.
 */
export type NewCallTab = 'people' | 'channels';

/** Why a tab's rows are off, if they are, given what is picked. */
export function lockedReason(
  tab: NewCallTab,
  peopleCount: number,
  channelName: string | null,
): string | null {
  if (tab === 'people' && channelName !== null) {
    return `You're calling #${channelName}. Remove it to call people instead.`;
  }
  if (tab === 'channels' && peopleCount > 0) {
    return peopleCount === 1
      ? 'A call is people or one channel. Clear the person you picked to call a channel.'
      : `A call is people or one channel. Clear the ${peopleCount} people you picked to call a channel.`;
  }
  return null;
}
