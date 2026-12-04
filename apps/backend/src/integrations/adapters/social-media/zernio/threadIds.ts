import type { ZernioReplyTarget } from './types';

/**
 * Thread ids of Zernio comment/mention tickets. DM threads keep the Meta format
 * (`{senderId}:{windowStart}`), so the shared 24h window logic works unchanged.
 *
 *   zcomment:{postId}:{commentId}   comment on the account's own post (reply in public)
 *   zmention:{mediaId}:{commentId}  Instagram @mention in a comment (reply through the mention API)
 *   znoreply:{key}                  caption/post mentions, Facebook mentions: no API reply
 *
 * Meta ids never contain ':' (Facebook uses '_'), so splitting on ':' is safe.
 */
export function encodeZernioThread(target: ZernioReplyTarget): string {
  switch (target.kind) {
    case 'comment':
      return `zcomment:${target.postId}:${target.commentId}`;
    case 'mention':
      return `zmention:${target.mediaId}:${target.commentId}`;
    case 'none':
      return `znoreply:${target.key}`;
  }
}

/** Null for a DM thread (anything that is not one of the prefixes above). */
export function decodeZernioThread(threadId: string): ZernioReplyTarget | null {
  const [prefix, first, second] = threadId.split(':');
  if (prefix === 'zcomment' && first && second) return { kind: 'comment', postId: first, commentId: second };
  if (prefix === 'zmention' && first && second) return { kind: 'mention', mediaId: first, commentId: second };
  if (prefix === 'znoreply') return { kind: 'none', key: threadId.slice('znoreply:'.length) };
  return null;
}
