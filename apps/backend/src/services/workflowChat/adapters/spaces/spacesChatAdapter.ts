import { MessageType } from '@xyne/shared';
import { findOrCreateConversation, updateConversation } from '@/apps/core/conversationUtils';
import { flowMessageContent } from '@/apps/core/ephemeralDelivery';
import { ContentFormat, type ChatActionResponse } from '@/apps/types';
import { repositories } from '@/database/repositories';
import { findRunThread } from '../../core/runObserver';
import type {
  ChatAdapter,
  ChatAnswer,
  ChatFailedRun,
  ChatGate,
  ChatInput,
  ChatThread,
} from '../../core/types';
import type { FlowDefinition } from '@xyne/shared';
import { failureCard, gateCard, workflowCard } from './cards';
import type { WorkflowCard } from './cards';

const MARKDOWN = { contentFormat: ContentFormat.MARKDOWN };

/** A gate's card is found again by this, kept in its message's metadata. */
interface GateMetadata {
  workflowGate?: string;
}
const gateKey = (gate: ChatGate): string => `${gate.executionId}:${gate.nodePath}`;

class SpacesChatAdapter implements ChatAdapter {
  readonly platform = 'spaces';

  async openThread(
    place: { installedAppId: string; channelId: string },
    userId: string,
    markdown: string
  ): Promise<ChatInput> {
    const { conversationId } = await findOrCreateConversation(
      place.channelId,
      userId,
      markdown,
      true,
      undefined,
      undefined,
      MessageType.USER,
      MARKDOWN
    );
    return { platform: this.platform, ...place, conversationId };
  }

  async postMessage(thread: ChatThread, markdown: string, userId?: string): Promise<void> {
    await this.postMarkdown(thread, markdown, userId);
  }

  private async postMarkdown(
    thread: ChatThread,
    markdown: string,
    userId?: string
  ): Promise<ChatActionResponse> {
    const app = await this.findApp(thread);
    return findOrCreateConversation(
      thread.channelId,
      userId ?? app.userId,
      markdown,
      true,
      thread.conversationId,
      undefined,
      userId ? MessageType.USER : MessageType.BOT,
      MARKDOWN
    );
  }

  async postGate(thread: ChatThread, gate: ChatGate): Promise<void> {
    await this.postCard(thread, gateCard(gate), { workflowGate: gateKey(gate) });
  }

  async postFailure(thread: ChatThread, run: ChatFailedRun): Promise<void> {
    await this.postCard(thread, failureCard(run));
  }

  private async postCard(
    thread: ChatThread,
    card: FlowDefinition,
    metadata?: GateMetadata
  ): Promise<ChatActionResponse> {
    const app = await this.findApp(thread);
    return findOrCreateConversation(
      thread.channelId,
      app.userId,
      flowMessageContent(card, app.appId, card.screenId),
      false,
      thread.conversationId,
      undefined,
      MessageType.BOT,
      metadata
    );
  }

  async closeGate(thread: ChatThread, gate: ChatGate, answer: ChatAnswer): Promise<void> {
    const app = await this.findApp(thread);
    const posted = await repositories.messages.findMany({
      conversationId: thread.conversationId,
      senderId: app.userId,
    });
    const key = gateKey(gate);
    // The newest: a gate asked again (a retry) posts a new card.
    const message = posted
      .reverse()
      .find((m) => (m.metadata as GateMetadata | null)?.workflowGate === key);
    if (message) {
      const card = gateCard(gate, answer);
      const content = flowMessageContent(card, app.appId, card.screenId);
      await updateConversation(message.messageId, content);
    }
  }

  /**
   * A REPLY_ON_MESSAGE note into the run's own thread comes from the app's bot: the workflow's
   * card when the step has one, else its text. Null for any other conversation, which the step
   * then posts to as it always has.
   */
  async postNote(
    executionId: string,
    conversationId: string,
    markdown: string,
    flow?: WorkflowCard
  ): Promise<ChatActionResponse | null> {
    const found = await findRunThread(executionId, [this]);
    if (found?.thread.conversationId !== conversationId) {
      return null;
    }
    return flow
      ? this.postCard(found.thread, workflowCard(flow, markdown))
      : this.postMarkdown(found.thread, markdown);
  }

  /** The worker runs with no workspace scope, so the thread and the app are checked against it here. */
  private async findApp({ workspaceId, conversationId, installedAppId }: ChatThread) {
    const [conversation, app] = await Promise.all([
      repositories.conversations.findByIdAndWorkspace(conversationId, workspaceId),
      repositories.installedApps.findFirst({ where: { id: installedAppId, workspaceId } }),
    ]);
    if (!conversation || !app) {
      throw new Error(`Thread ${conversationId} or app ${installedAppId} not found`);
    }
    return app;
  }
}

export const spacesChatAdapter = new SpacesChatAdapter();
