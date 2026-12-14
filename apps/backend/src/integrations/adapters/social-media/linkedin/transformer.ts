import { SOCIAL_MEDIA_INTERACTION_TYPES } from '@/integrations/social-media/constants';
import { BaseTransformer } from '@/integrations/core/baseTransformer';
import type { NormalizedData, ParseResult } from '@/integrations/core/types';
import type { ExternalSource } from '@prisma/client';
import { EmailType, FormFieldType } from '@xyne/shared';
import type { LinkedInInteraction } from './flow';
import { LINKEDIN_PAGE_FIELD, LINKEDIN_POST_LINK_FIELD, LINKEDIN_UNKNOWN_AUTHOR } from './constants';

export const linkedInPostUrl = (postUrn: string) => `https://www.linkedin.com/feed/update/${postUrn}`;
export const linkedInCommentExternalId = (sourceId: string, commentId: string) => `${sourceId}:comment:${commentId}`;

export class LinkedInTransformer extends BaseTransformer<unknown, NormalizedData> {
  async transform(payload: unknown, source?: ExternalSource): Promise<ParseResult<NormalizedData>> {
    const item = payload as Partial<LinkedInInteraction>;
    if (
      !source ||
      !item.kind ||
      !item.id ||
      !item.threadUrn ||
      !item.postUrn ||
      !item.text ||
      !(item.occurredAt instanceof Date)
    ) {
      return { success: false, error: 'Invalid LinkedIn interaction payload' };
    }

    const pageName = source.displayName;
    const authorName = item.authorName ?? LINKEDIN_UNKNOWN_AUTHOR;
    const isMention = item.kind === 'mention';
    const what = isMention ? 'mention of' : item.isThreadReply ? 'reply on' : 'comment on';
    const link = linkedInPostUrl(item.postUrn);

    return {
      success: true,
      data: {
        externalId: isMention
          ? `${source.id}:mention:${item.id}`
          : linkedInCommentExternalId(source.id, item.id),
        externalThreadId: item.threadUrn,
        author: {
          name: authorName,
          externalId: item.authorUrn,
        },
        content: item.text,
        emailData: {
          subject: `LinkedIn ${what} ${pageName} from ${authorName}`,
          from: authorName,
          to: [],
          type: EmailType.DEFAULT,
        },
        metadata: {
          eventType: isMention ? SOCIAL_MEDIA_INTERACTION_TYPES.MENTION : SOCIAL_MEDIA_INTERACTION_TYPES.REPLY,
          timestamp: item.occurredAt,
          source: 'social-media',
          fromEmailAddress: item.authorName ?? LINKEDIN_UNKNOWN_AUTHOR,
          webUrl: link,
        },
        ticketCustomFields: [
          {
            fieldName: LINKEDIN_PAGE_FIELD,
            fieldType: FormFieldType.STRING,
            value: pageName,
          },
          {
            fieldName: LINKEDIN_POST_LINK_FIELD,
            fieldType: FormFieldType.STRING,
            value: link,
          },
        ],
      },
    };
  }
}
