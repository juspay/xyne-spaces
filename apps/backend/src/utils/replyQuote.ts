import { derive, replyQuoteTemplate, type UnreadableString } from '@xyne/spec';
import { hasExistingQuote } from '@xyne/transform';
import { readRowFacts } from '@/database/readFacts';
import { composeSafe } from '@/services/encryption/unreadableBuilder';

interface PrevEmail {
  from: string;
  /** The previous mail's `emails.body` (sealed). */
  body: UnreadableString | null;
  createdAt: Date | number;
}

/** "Wed, Jan 7, 2026, 3:04 PM": the date of the quote's attribution line. */
const dateLabelOf = (createdAt: Date | number): string =>
  (createdAt instanceof Date ? createdAt : new Date(createdAt)).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

/**
 * A reply's HTML with the previous mail quoted under it, Gmail style. The previous body is sealed:
 * the `replyQuote` template builds the result (the reply as it is when that body is empty or the
 * reply already holds a quote), and `quotedCids` are the `cid:` images the quoted body references
 * (its `imgCids` fact), which reattachTrailImages sends again.
 */
export const appendReplyQuote = async (
  body: string | UnreadableString,
  prev: PrevEmail,
  workspaceId: string,
): Promise<{ body: UnreadableString | string; quotedCids: string[] }> => {
  if (!prev.body || (typeof body === 'string' && hasExistingQuote(body))) return { body, quotedCids: [] };
  const [quoted, facts] = await Promise.all([
    composeSafe(
      {
        template: replyQuoteTemplate,
        inputs: {
          ...(typeof body === 'string' ? { body } : { unreadableBody: body }),
          quoted: prev.body,
          from: prev.from,
          dateLabel: dateLabelOf(prev.createdAt),
        },
        current: null,
      },
      { workspaceId },
    ),
    readRowFacts('Email', { body: prev.body }, { body: { imgCids: derive.imgCids } }, workspaceId),
  ]);
  if (quoted.unchanged) return { body, quotedCids: [] };
  return { body: quoted.value, quotedCids: facts.body?.imgCids ?? [] };
};
