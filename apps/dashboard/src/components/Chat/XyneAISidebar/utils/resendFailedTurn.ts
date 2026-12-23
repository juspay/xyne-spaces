import type { Dispatch, SetStateAction } from 'react';
import type { useXyneAIStream } from '../../../../hooks/useXyneAIStream';
import type { Message } from './XyneAITypes';

type SubmitQuery = ReturnType<typeof useXyneAIStream>['submitQuery'];

/**
 * Send a failed turn again: drop its user message and its failed reply, then submit the same
 * message (same attachments, parent and agent). For a turn that never reached the server, such
 * as one this browser couldn't sign before its device was approved.
 */
export async function resendFailedTurn(
  messages: Message[],
  setMessages: Dispatch<SetStateAction<Message[]>>,
  submitQuery: SubmitQuery,
  botMessageId: string,
): Promise<void> {
  const botIndex = messages.findIndex(m => m.id === botMessageId);
  const bot = messages[botIndex];
  if (!bot) return;
  const user =
    (bot.parentId ? messages.find(m => m.id === bot.parentId && m.type === 'user') : undefined) ??
    messages
      .slice(0, botIndex)
      .reverse()
      .find(m => m.type === 'user');
  if (!user || user.textUnavailable) return;

  // submitQuery reads the messages through the state updater, so it sees them without this turn.
  setMessages(prev => prev.filter(m => m.id !== bot.id && m.id !== user.id));
  const agentSlug = bot.agentSlug ?? user.agentSlug;
  await submitQuery(
    user.content,
    user.attachments ?? [],
    user.selectionContexts,
    user.content,
    undefined, // userTags
    user.parentId ?? undefined, // parentMessageId: where the failed turn hung
    undefined, // isRegenerate
    undefined, // isEditUserMessage
    undefined, // editedUserMessageId
    undefined, // parentAssistantMessageId
    agentSlug ? { agentSlug } : undefined,
  );
}
