import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChannelScopeType, parseInitialMessageMd } from '@xyne/shared';

import { composerHtmlToPlainText } from '@/src/components/input-composer/utils/conversation-input.utils';
import type { BaseConversationSurface } from '@/src/features/chat/baseConversationSurface';
import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import { storedConversation } from '@/src/features/chat/v3/local/lookup';
import { channelScopeParams, messageScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import { useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';

type RootMessage = Parameters<typeof messageScopeParams>[0];

const parseMetadata = (value: string | null | undefined): Record<string, unknown> | null => {
  try {
    const parsed: unknown = value ? JSON.parse(value) : null;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Chat V3 reads the thread root from its SQLite store, so Ask AI works offline. */
const localRootMessage = (channelId: string, threadId: string): RootMessage | undefined => {
  const stored = storedConversation(channelId, threadId);
  const summary = parseInitialMessageMd(
    typeof stored?.['initial_message_md'] === 'string' ? stored['initial_message_md'] : undefined,
  );
  if (!stored || !summary) return undefined;
  const attachments = stored['initialMessageAttachments'];
  return {
    senderId: summary.senderId ?? '',
    content: summary.content ?? '',
    metadata: parseMetadata(summary.metadata),
    attachments: Array.isArray(attachments) ? attachments : [],
  };
};

/**
 * The thread header's parent-conversation link and thread-scoped Ask AI, with the
 * thread's reply count and replies, read from the same root conversation.
 */
export const useThreadHeaderActions = ({
  channelId,
  threadId,
  channel,
  isDM,
}: {
  channelId: string;
  threadId: string;
  channel: Parameters<typeof channelScopeParams>[0];
  isDM: boolean;
}): {
  replyCount: number;
  repliesMd: string | null | undefined;
  /** The message the thread hangs off, when loaded. */
  rootMessage: Parameters<typeof messageScopeParams>[0] | undefined;
  handleOpenParentConversation: () => void;
  handleAskAI: () => void;
} => {
  const router = useRouter();
  const { surface: surfaceParam } = useLocalSearchParams<{ surface?: string }>();

  const baseConversationSurface: BaseConversationSurface =
    surfaceParam === 'dms' || isDM || channel?.scopeType === ChannelScopeType.GROUP_DM
      ? 'dms'
      : 'channels';

  /**
   * Slack's treatment: the pill names the parent conversation, so tapping it
   * goes there. dismissTo pops to the chat screen when it already sits below
   * this thread and replaces the thread with it when it does not (deeplink,
   * notification), so no entry point can strand a thread underneath.
   *
   * Deliberately not `onBack` — that is canGoBack() ? back() : replace(), which
   * from an Activity entry lands on Activity while the pill names the channel.
   */
  const handleOpenParentConversation = useCallback(() => {
    router.dismissTo({
      pathname: '/chat/[channelId]',
      params: { channelId, surface: baseConversationSurface },
    });
  }, [baseConversationSurface, channelId, router]);

  const [conversation] = useQuery(queries.getConversationById({ conversationId: threadId }), {
    enabled: Boolean(threadId),
  });
  const rootMessage = conversation?.initialMessage;
  // Fixed for the mount, so V2 never opens a SQLite read.
  const [v3] = useState(isChatV3Enabled);

  const handleAskAI = useCallback(() => {
    const root = (v3 ? localRootMessage(channelId, threadId) : undefined) ?? rootMessage;
    router.push({
      pathname: '/xyne-ai',
      params: {
        ...channelScopeParams(channel),
        conversationId: threadId,
        ...(root
          ? messageScopeParams(root, composerHtmlToPlainText)
          : { previewText: 'Thread' }),
      },
    });
  }, [channel, channelId, rootMessage, router, threadId, v3]);

  return {
    replyCount: conversation?.replyCount ?? 0,
    repliesMd: conversation?.replies_md,
    rootMessage,
    handleOpenParentConversation,
    handleAskAI,
  };
};
