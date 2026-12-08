import { memo, useEffect, useRef } from 'react';
import { useSelector } from '@xstate/react';
import { ChannelVisibility, parseRepliesMd } from '@xyne/shared';

import { composerHtmlToPlainText } from '@/src/components/input-composer/utils/conversation-input.utils';
import { useAuth } from '@/src/contexts/AuthContext';
import { messageScopeParams } from '@/src/features/xyne-ai/model/askAIParams';
import { useAgentProgress } from '@/src/hooks/useAgentProgress';
import {
  useChannelById,
  useChannelDisplayName,
  useVisibleChannelById,
} from '@/src/hooks/useChannels';
import { useQuery } from '@/src/hooks/useQuery';
import { stateMachineActor } from '@/src/machines/stateMachine';
import { useStartupPhase } from '@/src/providers/StartupPhaseProvider';
import { queries } from '@/src/zero/queries';

import { agentIdsOf } from '../../hooks/use-sender-is-agent';
import { reportBubbleAgents, reportBubbleLook, unparkThread } from '../../model/bubble-store';
import { bubbleFaceIds, parkedThreadGone } from '../../model/bubbles';
import { roomKindOf, roomTitle } from '../../model/room-title';

type BubbleWatchProps = {
  channelId: string;
  threadId: string;
};

/**
 * Follows one parked thread while it is parked, and draws nothing. Its
 * conversation, from the query the thread header reads (one per bubble),
 * gives the title and faces; its room's name comes from the rooms the app
 * already holds, as the header names it. Once the conversation is gone, or
 * you have left its room, it lets the bubble go. Its agents come through the
 * progress feed the thread's typing bar reads: working while any runs,
 * answered when they finish.
 */
export const BubbleWatch = memo(function BubbleWatch({
  channelId,
  threadId,
}: BubbleWatchProps): null {
  useBubbleLook(channelId, threadId);
  useBubbleAgents(channelId, threadId);
  return null;
});

function useBubbleLook(channelId: string, threadId: string): void {
  const { user } = useAuth();
  const [conversation, details] = useQuery(
    queries.getConversationById({ conversationId: threadId }),
  );
  const channel = useChannelById(channelId);
  const isMember = useVisibleChannelById(channelId) !== undefined;
  const { isVisibleChannelsReady } = useStartupPhase();
  const displayName = useChannelDisplayName(channel, user?.user_id ?? '');
  const agentIds = useSelector(stateMachineActor, state => agentIdsOf(state.context.users));

  const rootMessage = conversation?.initialMessage;
  const roomKind = roomKindOf(channel?.scopeType);
  const isPrivate = roomKind === 'channel' && channel?.visibility === ChannelVisibility.PRIVATE;
  const title = rootMessage
    ? messageScopeParams(rootMessage, composerHtmlToPlainText).previewText
    : 'Thread';
  const channelName = channel ? roomTitle(displayName, roomKind, isPrivate) : '';
  const rootSenderId = rootMessage?.senderId;
  const repliesMd = conversation?.replies_md;
  const loaded = conversation !== undefined;

  useEffect(() => {
    if (!loaded) return;
    reportBubbleLook(threadId, {
      title,
      channelName,
      faceIds: bubbleFaceIds(rootSenderId, parseRepliesMd(repliesMd).repliers, id =>
        agentIds.has(id),
      ),
    });
  }, [agentIds, channelName, loaded, repliesMd, rootSenderId, threadId, title]);

  // Whether its room was ever yours while parked: only leaving one counts.
  const wasMemberRef = useRef(false);
  const conversationState =
    details.type !== 'complete' ? 'loading' : loaded ? 'present' : 'missing';
  const roomState = !isVisibleChannelsReady ? 'loading' : isMember ? 'member' : 'not-member';
  useEffect(() => {
    if (roomState === 'member') wasMemberRef.current = true;
    const gone = parkedThreadGone({
      conversation: conversationState,
      room: roomState,
      wasMember: wasMemberRef.current,
    });
    if (gone) unparkThread(threadId);
  }, [conversationState, roomState, threadId]);
}

function useBubbleAgents(channelId: string, threadId: string): void {
  const { agents } = useAgentProgress(threadId, channelId);
  const running = agents.length > 0;
  const agentKey = agents
    .map(agent => agent.agentUserId)
    .filter((id): id is string => !!id)
    .join(',');
  const agentName = agents.find(agent => agent.agentName)?.agentName ?? null;

  useEffect(() => {
    // Keyed by the agents, so a new tool label on the same run is not a change.
    reportBubbleAgents(
      threadId,
      running ? { agentIds: agentKey ? agentKey.split(',') : [], agentName } : null,
    );
  }, [agentKey, agentName, running, threadId]);
}
