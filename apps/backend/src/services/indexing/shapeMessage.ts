import { derive, UnreadableString, type FieldFacts } from '@xyne/spec';
import { vespaMessageHasLinksTemplate, vespaMessageLinksTemplate, vespaMessageTextTemplate } from '@xyne/spec';
import { composeIndexValues } from '@/services/encryption/unreadableBuilder';
import { textForIndex } from '@/vespa/indexText';
import { sealedValue } from './sealedValue';
import { deriveStoredFacts } from '@/zero/unreadableTransaction';
import { buildMessageDoc, type MessageDoc } from './buildMessageDoc';
import type { MessageRow } from './fetchMessage';

/**
 * A message's Vespa document from its row, without reading its content here. With client encryption on, the
 * encryption service builds the text and links next to the plaintext and returns them encrypted, and returns the
 * mentions as facts (ids). With it off, the same templates and extractors run here on the plaintext.
 */
export async function shapeMessage(row: MessageRow): Promise<MessageDoc> {
  const { message } = row;
  const content = sealedValue(message.content);

  const [composed, mentions] = await Promise.all([
    composeMessageValues(content, message.workspaceId),
    deriveMessageMentions(message),
  ]);
  const [text, links, hasLinks] = composed.map(value => textForIndex(value));

  return buildMessageDoc(row, {
    text: text ?? '',
    links: links ?? '[]',
    hasLinks: hasLinks ?? 'false',
    mentions: mentions.userIds ?? [],
    groupMentions: mentions.spanMentionGroupIds ?? [],
    channelMentions: mentions.channelMentionIds ?? [],
  });
}

/** The message's text, links and whether it has links, built next to the plaintext. */
function composeMessageValues(content: UnreadableString, workspaceId: string): Promise<UnreadableString[]> {
  const requests = [
    { template: vespaMessageTextTemplate, inputs: { content } },
    { template: vespaMessageLinksTemplate, inputs: { content } },
    { template: vespaMessageHasLinksTemplate, inputs: { content } },
  ];
  return composeIndexValues(requests, { workspaceId });
}

/** The users, groups and channels the message mentions, as ids. */
async function deriveMessageMentions(message: MessageRow['message']): Promise<FieldFacts> {
  const spec = {
    content: {
      userIds: derive.userIds,
      spanMentionGroupIds: derive.spanMentionGroupIds,
      channelMentionIds: derive.channelMentionIds,
    },
  };
  const [facts] = await deriveStoredFacts('messages', [message], spec, message.workspaceId);
  return facts?.['content'] ?? {};
}
