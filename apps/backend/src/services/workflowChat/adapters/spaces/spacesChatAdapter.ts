import { MessageType } from '@xyne/shared';
import type { FlowDefinition } from '@xyne/shared';
import type { Attachment } from '@xyne/workflow-sdk/common';
import { getAutomationsBotUserId } from '@/automations/steps/automations-bot';
import { findOrCreateConversation, updateConversation } from '@/apps/core/conversationUtils';
import type { ChatActionResponse } from '@/apps/types';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { fileDiscussion } from '@/sdlc/entityLinkService';
import { assertChannelMembershipOf } from '@/utils/channelMembership';
import { flowMessageContent } from '@/utils/contentUtils';
import { escapeHtml } from '@/utils/htmlEscape';
import { persistence } from '@/workflowsV2/runtime';
import type { XyneCtx } from '@/workflowsV2/types';
import { chatInputSchema } from '../../core/types';
import type { ChatInput, ChatMessage, ChatPlace, ChatThread } from '../../core/types';
import { WORKFLOW_APP_ID, workflowCard } from './cards';
import type { WorkflowCard } from './cards';
import { copyForMessage } from './spacesFiles';

export const runUrl = ({ frontendUrl, workspaceId }: ChatThread, executionId: string): string =>
  `${frontendUrl}/${workspaceId}/workflows/runs/${executionId}`;

export async function findRunThread(executionId: string): Promise<ChatThread | null> {
  const run = await repositories.workflowExecutions.findById(executionId);
  const chat = run?.context ? JSON.parse(run.context).trigger?.chat : undefined;
  const { data: input } = chatInputSchema.safeParse(chat);
  if (!run || !input) {
    return null;
  }
  // The thread comes with the run's input, so whoever started the run must be allowed to post there.
  const userId = await persistence.startedBy(executionId);
  if (!userId) {
    return null;
  }
  const { workspaceId } = run;
  const refusal = await spacesChatAdapter.postRefusal({ userId, workspaceId }, input);
  return refusal ? null : { ...input, workspaceId };
}

function messageHtml({ title, fields }: ChatMessage): string {
  const heading = title ? `<p><strong>${escapeHtml(title)}</strong></p>` : '';
  const answers = fields.map(({ label, value }) => {
    const text = escapeHtml(value).replace(/\n/g, '<br>');
    return `<p><strong>${escapeHtml(label)}:</strong> ${text}</p>`;
  });
  return heading + answers.join('');
}

class SpacesChatAdapter {
  async openThread(
    ctx: XyneCtx,
    place: ChatPlace,
    message: ChatMessage,
    files: readonly Attachment[]
  ): Promise<ChatInput> {
    const { channelId, discussionOwner, frontendUrl } = place;
    await this.assertCanPost(ctx, place);
    const { conversationId } = await this.postAsPerson(ctx, place, message, files);
    if (discussionOwner && !place.conversationId) {
      await fileDiscussion(db, { owner: discussionOwner, channelId, conversationId }, ctx);
    }
    return { channelId, conversationId, frontendUrl };
  }

  async postAsPerson(
    ctx: XyneCtx,
    { channelId, conversationId }: ChatPlace,
    message: ChatMessage,
    files: readonly Attachment[]
  ): Promise<ChatActionResponse> {
    return findOrCreateConversation(
      channelId,
      ctx.userId,
      messageHtml(message),
      false,
      conversationId,
      await copyForMessage(ctx, files),
      MessageType.USER
    );
  }

  async postAsBot(
    { workspaceId, channelId, conversationId }: ChatThread,
    content: string | FlowDefinition
  ): Promise<ChatActionResponse> {
    const conversation = await repositories.conversations.findByIdAndWorkspace(
      conversationId,
      workspaceId
    );
    if (!conversation) {
      throw new Error(`Thread ${conversationId} not found`);
    }
    const isText = typeof content === 'string';
    return findOrCreateConversation(
      channelId,
      await getAutomationsBotUserId(workspaceId),
      isText ? content : flowMessageContent(content, WORKFLOW_APP_ID),
      isText,
      conversationId,
      undefined,
      MessageType.BOT
    );
  }

  async postWorkflowCard(
    { executionId, stepName, stepType }: { executionId: string; stepName: string; stepType: string },
    conversationId: string,
    card: WorkflowCard,
    fallbackText?: string,
    messageId?: string
  ): Promise<ChatActionResponse | null> {
    const thread = await findRunThread(executionId);
    if (thread?.conversationId !== conversationId) {
      return null;
    }
    const postedBy = { executionId, nodePath: stepName };
    const flow = workflowCard(card, postedBy, fallbackText);
    if (!messageId) {
      return this.postAsBot(thread, flow);
    }
    const message = await repositories.messages.findById(messageId);
    const isOwn = await persistence.postedMessage(executionId, stepType, messageId);
    if (message?.conversationId !== conversationId || !isOwn) {
      throw new Error(`Message ${messageId} is not a card this run posted in this thread`);
    }
    return updateConversation(messageId, flowMessageContent(flow, WORKFLOW_APP_ID));
  }

  async assertCanPost(ctx: XyneCtx, place: ChatPlace): Promise<void> {
    const refusal = await this.postRefusal(ctx, place);
    if (refusal) {
      throw new Error(refusal);
    }
  }

  async postRefusal(
    { userId, workspaceId }: XyneCtx,
    { channelId, conversationId }: ChatPlace
  ): Promise<string | undefined> {
    const access = await assertChannelMembershipOf({ id: userId, workspaceId }, channelId);
    if (!access.ok) {
      return access.error;
    }
    if (conversationId) {
      const thread = await repositories.conversations.findByIdAndWorkspace(
        conversationId,
        workspaceId
      );
      if (thread?.channelId !== channelId) {
        return 'This thread is not in this channel.';
      }
    }
    return undefined;
  }
}

export const spacesChatAdapter = new SpacesChatAdapter();
