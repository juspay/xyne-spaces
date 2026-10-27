import { composerHtmlToPlainText } from '@/src/components/input-composer/utils/conversation-input.utils';
import { channelScopeParams, messageScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import type { MessageRowModel } from '../model/chatRow.types';
import type { AttachmentInput } from '../model/conversationInput';
import { channelHtmlToPlainText } from '../model/messageCopy';

type ScopeChannel = Parameters<typeof channelScopeParams>[0];

/** Route params for `/xyne-ai`, scoped to the long-pressed message (v2 `handleAskAI`). */
export const askAiParams = (
  model: MessageRowModel,
  html: string,
  attachments: readonly AttachmentInput[],
  channel: ScopeChannel,
  isThread: boolean,
): Record<string, string> => {
  const attachmentIds = attachments.map(({ id }) => id);
  return {
    ...channelScopeParams(channel),
    conversationId: model.conversationId,
    ...messageScopeParams(
      {
        senderId: model.sender.senderId,
        content: html,
        // The row keeps the parsed call, not the raw metadata the pill logic reads.
        metadata: model.callPreview
          ? { isCallMessage: true, callTitle: model.callPreview.title }
          : { isFlowJson: model.isFlowJson },
        attachments,
      },
      isThread ? composerHtmlToPlainText : channelHtmlToPlainText,
    ),
    ...(attachmentIds.length > 0 ? { attachmentIds: attachmentIds.join(',') } : {}),
  };
};
