import { z } from 'zod';
import { defineIngestParser, type IngestRecord } from '@xyne/spec';

const GROUP_MENTION = /<!subteam\^([^>|]+)(?:\|[^>]*)?>/g;

/**
 * A page of Slack messages (`conversations.replies`, `conversations.history`), as `{ messages }`:
 * per message, the user groups its text mentions. `facts` `{ ts, groupIds }`, every mention in
 * the order it appears (a group mentioned twice is listed twice); no values. What a backfill
 * that rewrites `@unknown group` placeholders needs, without the text.
 */
export const slackGroupMentionsParser = defineIngestParser({
  name: 'slackGroupMentions',
  context: z.object({}).default({}),
  parse: input => {
    const messages: unknown[] = Array.isArray((input as { messages?: unknown } | null)?.messages) ? (input as { messages: unknown[] }).messages : [];
    const items: IngestRecord[] = [];
    for (const raw of messages) {
      const { ts, text } = (raw ?? {}) as { ts?: unknown; text?: unknown };
      if (typeof ts !== 'string') continue;
      const groupIds = typeof text === 'string' ? Array.from(text.matchAll(GROUP_MENTION), match => match[1]!) : [];
      items.push({ facts: { ts, groupIds }, values: {} });
    }
    return { items };
  },
});
