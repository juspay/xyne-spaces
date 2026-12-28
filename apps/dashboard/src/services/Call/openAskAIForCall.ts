import { xyneAIActor } from '../../machines/xyneAIMachine';

type AskableCall = {
  channelId?: string | null;
  title?: string | null;
  metadata?: unknown;
};

/** Opens Ask AI in a fresh chat on the call, sending `initialQuery` if given. */
export function openAskAIForCall(
  call: AskableCall,
  { initialQuery, trackSource }: { initialQuery?: string; trackSource: string },
): void {
  const conversationId = (call.metadata as { conversationId?: string } | null)?.conversationId;
  xyneAIActor.send({
    type: 'OPEN',
    trackSource,
    ...(call.channelId ? { channelId: call.channelId } : {}),
    threadInfo: conversationId ? { conversationId, previewText: call.title ?? 'Call' } : null,
    startFreshChat: true,
    ...(initialQuery ? { initialQuery } : {}),
  });
}
