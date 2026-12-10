import { postAnswer, reactAgreement } from '@/services/proactivity/delivery';
import type { ProactivityConfig } from '@/services/proactivity/config';
import type { ProactivityPolicy } from '@/services/proactivity/policy';
import type {
  DeadlineJob,
  EpisodeEvent,
  EpisodeRow,
  WatchedMessage,
} from '@/services/proactivity/pipeline';
import { inWorkspace } from '../base';

// The pipeline imports this file, so it is imported lazily here.

/** The message hook's watch of a new message, in its sender's workspace. */
export function watchMessageInWorkspace(
  message: WatchedMessage,
  channelId: string,
  isReply: boolean,
  fromPerson: boolean
): Promise<void> {
  return inWorkspace(
    ['Message', 'Conversation', 'Channel', 'User', 'AgentProactivityDecision'],
    "proactivity message hook: watches the sender's message in the sender's workspace",
    { userId: message.senderId, workspaceId: message.workspaceId },
    async () => {
      const { watchMessage } = await import('@/services/proactivity/pipeline');
      await watchMessage(message, channelId, isReply, fromPerson);
    }
  );
}

/** A deadline job's episode, taken if due and run, in the asker's workspace. */
export function runDueEpisodeInWorkspace(
  job: DeadlineJob,
  workspaceId: string,
  config: ProactivityConfig,
  policy: ProactivityPolicy,
  lastTry: boolean
): Promise<void> {
  return inWorkspace(
    ['AgentProactivityDecision', 'Message', 'Channel'],
    "proactivity deadline: runs the asker's episode in the asker's workspace",
    { userId: job.senderId, workspaceId },
    async () => {
      const { runDueEpisode } = await import('@/services/proactivity/pipeline');
      await runDueEpisode(job, config, policy, lastTry);
    }
  );
}

/** A draft event of an episode, as the asker, under the episode lock. */
export function handleEpisodeEventInWorkspace(
  episodeId: string,
  episode: EpisodeRow,
  event: EpisodeEvent
): Promise<void> {
  return inWorkspace(
    ['AgentProactivityDecision', 'Message', 'Channel'],
    "proactivity draft: settles the asker's episode in the asker's workspace",
    { userId: episode.senderId, workspaceId: episode.workspaceId },
    async () => {
      const { handleEpisodeEvent } = await import('@/services/proactivity/pipeline');
      await handleEpisodeEvent(episodeId, episode, event);
    }
  );
}

/** The agent's 👍 on an answer, written as the agent's bot: the reaction is its own. */
export function reactAgreementAsAgentInWorkspace(
  agentUserId: string,
  workspaceId: string,
  messageId: string
): Promise<void> {
  return inWorkspace(
    ['Reaction', 'ReactionCount'],
    "proactivity: the agent's reaction is written as its own bot",
    { userId: agentUserId, workspaceId },
    async () => reactAgreement(agentUserId, messageId)
  );
}

/** The agent's answer in the asker's thread, written as the agent's bot: the message is its own. */
export function postAnswerAsAgentInWorkspace(
  workspaceId: string,
  input: {
    channelId: string;
    conversationId: string;
    agentUserId: string;
    text: string;
    agentUserIds: Set<string>;
  }
): Promise<string> {
  return inWorkspace(
    ['Message', 'Conversation'],
    "proactivity: the agent's answer is written as its own bot",
    { userId: input.agentUserId, workspaceId },
    async () => postAnswer(input)
  );
}
