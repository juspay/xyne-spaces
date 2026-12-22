import {
  clockLabel,
  dayMonthYearOf,
  MS_PER_DAY,
} from '@/src/features/conversation/model/message-time';

/** A message of the thread, as the card needs it. */
export type ThreadMessage = {
  messageId: string;
  senderId: string;
  /** The message HTML. */
  content: string;
  createdAt: number;
  isDeleted: boolean;
  edited: boolean;
  msgType: string;
};

/** A message in the new part, or the replies folded between two of them. */
export type FreshItem<M extends ThreadMessage = ThreadMessage> =
  { kind: 'message'; message: M } | { kind: 'fold'; count: number };

export type ThreadCardModel<M extends ThreadMessage = ThreadMessage> = {
  root: M | null;
  /** Read replies the card leaves out; "N earlier replies" opens the thread. */
  earlierCount: number;
  /** Read replies shown for context, oldest first. */
  older: M[];
  /** The replies after your last read, with at most one fold. Empty when nothing is new. */
  fresh: FreshItem<M>[];
  /** How many replies are new, folded ones included. */
  newCount: number;
};

/** Replies a card shows in all, read or new, before it folds. */
const CONTEXT_REPLIES = 2;
/** New replies shown in full; past this, the middle folds. */
const MAX_FRESH_SHOWN = 3;

/** True when the message mentions this user by name (not a group or @here). */
export function mentionsUser(content: string, userId: string): boolean {
  if (!userId) return false;
  return (
    content.includes(`data-user-id="${userId}"`) || content.includes(`data-user-id='${userId}'`)
  );
}

/**
 * What a thread card shows: the first message, then the newest replies, with
 * everything after your last read set apart as new.
 *
 * - Nothing new: the last two replies.
 * - Up to three new: all of them, after one read reply when there is room.
 * - More than three new: the latest two, the rest folded before them. A reply
 *   that mentions you is kept even when it is older, ahead of the fold, so the
 *   card never hides the message that needs you.
 *
 * System messages are not replies. A deleted reply is never new, so a thread
 * whose new replies were all deleted reads as read. Your own replies are never
 * new: sending one moves your last read past it.
 *
 * `readUpTo` is when you last read the thread; null when unknown, and then
 * nothing is new.
 */
export function buildThreadCard<M extends ThreadMessage>(
  messages: readonly M[],
  readUpTo: number | null,
  selfId: string,
): ThreadCardModel<M> {
  const root = messages[0] ?? null;
  const replies = messages.slice(1).filter(message => message.msgType !== 'SYSTEM');

  const isNew = (message: M): boolean =>
    readUpTo !== null &&
    message.createdAt > readUpTo &&
    message.senderId !== selfId &&
    !message.isDeleted;
  const freshMessages = replies.filter(isNew);
  const read = replies.filter(message => !isNew(message));

  const fresh = foldFresh(freshMessages, selfId);
  const shownFresh = fresh.filter(item => item.kind === 'message').length;
  const olderCount = Math.max(0, CONTEXT_REPLIES - shownFresh);
  const older = olderCount === 0 ? [] : read.slice(-olderCount);

  return {
    root,
    earlierCount: read.length - older.length,
    older,
    fresh,
    newCount: freshMessages.length,
  };
}

function foldFresh<M extends ThreadMessage>(fresh: readonly M[], selfId: string): FreshItem<M>[] {
  const asItem = (message: M): FreshItem<M> => ({ kind: 'message', message });
  if (fresh.length <= MAX_FRESH_SHOWN) return fresh.map(asItem);

  const last = fresh.length - 1;
  const tail = fresh.slice(-CONTEXT_REPLIES).map(asItem);
  // A mention among the two kept at the end is already shown.
  let mention = -1;
  for (let i = last - CONTEXT_REPLIES; i >= 0; i -= 1) {
    if (mentionsUser(fresh[i]!.content, selfId)) {
      mention = i;
      break;
    }
  }
  if (mention === -1) {
    return [{ kind: 'fold', count: fresh.length - CONTEXT_REPLIES }, ...tail];
  }
  // The mention, the replies around it folded, then the latest.
  return [asItem(fresh[mention]!), { kind: 'fold', count: fresh.length - 2 }, asItem(fresh[last]!)];
}

/** "2 new replies", or "1 new reply on your thread" when you started it. */
export function newRepliesLabel(count: number, isYourThread: boolean): string {
  const replies = count === 1 ? '1 new reply' : `${count} new replies`;
  return isYourThread ? `${replies} on your thread` : replies;
}

/** "Diego, Aria, Kofi and you", or "Diego, Aria, Kofi and 3 others". */
export function peopleLabel(firstNames: readonly string[], includesYou: boolean): string {
  const MAX_NAMED = 3;
  if (firstNames.length === 0) return includesYou ? 'Only you' : '';
  const named = firstNames.slice(0, MAX_NAMED);
  const others = firstNames.length - named.length;
  const tail: string[] = [];
  if (others > 0) tail.push(others === 1 ? '1 other' : `${others} others`);
  else if (includesYou) tail.push('you');
  const all = [...named, ...tail];
  if (all.length === 1) return all[0]!;
  return `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]!}`;
}

/** "6:19 pm" today, "Yesterday at 6:19 pm", then "18 Dec at 6:19 pm". */
export function messageTimeLabel(createdAt: number, nowMs: number): string {
  const date = new Date(createdAt);
  const now = new Date(nowMs);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const clock = clockLabel(date);
  if (createdAt >= startOfToday) return clock;
  if (createdAt >= startOfToday - MS_PER_DAY) return `Yesterday at ${clock}`;
  return `${dayMonthYearOf(date, now)} at ${clock}`;
}
