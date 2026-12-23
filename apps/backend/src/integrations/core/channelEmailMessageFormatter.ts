import { joinTextTemplate, type UnreadableString } from '@xyne/spec';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import type { NormalizedData } from './types';

export interface ChannelEmailMessageMetadata {
  messageSubtype: 'channel_email';
  /** Empty for a sealed subject (desk Gmail): it is the first line of the message instead (channelEmailContent). */
  subject: string;
  from: string;
  to: string;
  cc: string[];
  bcc: string[];
}

export function buildChannelEmailMessageMetadata(
  normalizedData: NormalizedData,
  channelDisplayName?: string,
): ChannelEmailMessageMetadata | null {
  const emailData = normalizedData.emailData;
  if (!emailData) {
    return null;
  }

  return {
    messageSubtype: 'channel_email',
    // Message metadata is plain JSON: a sealed subject never goes in it.
    subject: typeof emailData.subject === 'string' ? emailData.subject : '',
    from: emailData.from || '',
    to: channelDisplayName || (emailData.to || []).join(', '),
    cc: emailData.cc || [],
    bcc: emailData.bcc || [],
  };
}

/**
 * The chat message of an email sent to a channel's address. A sealed subject (desk Gmail) cannot go in the
 * plain metadata header, so compose puts it as the message's bold first line, HTML-escaped, above the body;
 * the result stays sealed. A plain subject stays in the header and the content is as it came.
 */
export async function channelEmailContent(
  normalizedData: NormalizedData,
  workspaceId: string,
): Promise<string | UnreadableString> {
  const subject = normalizedData.emailData?.subject;
  const content = normalizedData.content;
  if (subject === undefined || typeof subject === 'string') return content;
  const result = await composeSafe(
    {
      template: joinTextTemplate,
      inputs: {
        parts: [
          '<p><strong>',
          { sealed: subject, steps: ['escapeHtml'] },
          '</strong></p>',
          typeof content === 'string' ? content : { sealed: content },
        ],
      },
    },
    { workspaceId },
  );
  if (result.unchanged) throw new Error('compose answered no channel email content');
  return result.value;
}

/**
 * The author as message metadata (plain JSON) may hold it: a sealed display name (desk Gmail) is left out
 * and the address shown in its place.
 */
export function storableAuthor(author: NormalizedData['author']): { name: string; email?: string; externalId?: string } {
  if (typeof author.name === 'string') return { ...author, name: author.name };
  return { ...author, name: author.email ?? 'Unknown' };
}
