import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { OrgLLMServiceAccountPurpose, NudgeKind, SurfaceAreaType } from '@xyne/shared';
import {
  NudgeOutputSchemaLenient,
  type ProactiveNudgeOutputLenient,
} from '@/services/nudges/proactiveNudgeSchemas';
import { compileFallbackPrompt, getPromptFromLangfuse } from '@/agents/xyne-ai/langfuse/index.js';
import { logLLMCallStart, logLLMError } from '@/agents/agentLogger';
import { chatCompletion } from '@/services/llm/llmTransport';
import { sealedJson, type ShapedSealed } from '@/services/llm/sealedPrompt';
import type {
  ExplicitNudgeAction,
  MessageNudgeEvaluationContext,
  MessageNudgePayload,
  NudgeCandidate,
  NudgeDefinition,
} from '../types';
import { isEligibleMessage, buildMessageNudgeContext, nudgeText, readNudgeMessageText } from './helpers';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';

const CREATE_TICKET_PROMPT_NAME = 'nudge_create_ticket_from_message';
const CREATE_TICKET_PROMPT_LABEL = 'production';

type CreateTicketNudgeLLMContext = {
  messageId: string;
  channelId: string;
  projectId: string;
  /** The workspace whose keys the input's sealed message bodies are under. */
  workspaceId: string | null;
};

/** A message body in the input: sealed (HTML stripped inside the compose) or plain. */
type NudgeInputText = string | ShapedSealed;

type CreateTicketNudgeLLMInput = {
  current_message: {
    id: string;
    text: NudgeInputText;
    author_user_id: string;
    author_display_name: string;
    timestamp_iso: string;
    channel_id: string;
    channel_name: string;
    thread_id: string;
  };
  current_thread_messages: Array<{
    id: string;
    text: NudgeInputText;
    author_user_id: string;
    author_display_name: string;
    timestamp_iso: string;
  }>;
  existing_project_tags: string[];
};

async function resolveCreateTicketPrompt(): Promise<string> {
  const dedicatedPrompt = (
    await getPromptFromLangfuse(CREATE_TICKET_PROMPT_NAME, {
      label: CREATE_TICKET_PROMPT_LABEL,
    })
  )?.trim() || null;

  if (dedicatedPrompt) {
    return dedicatedPrompt;
  }

  const fallbackPrompt = compileFallbackPrompt('nudge_extractor')?.trim() || null;
  if (fallbackPrompt) {
    logger.warn('[CREATE_TICKET_FROM_MESSAGE] Dedicated prompt missing, using fallback prompt', {
      promptName: CREATE_TICKET_PROMPT_NAME,
    });
    return fallbackPrompt;
  }

  throw new Error(
    `[CREATE_TICKET_FROM_MESSAGE] No prompt available for ${CREATE_TICKET_PROMPT_NAME}`,
  );
}

async function runCreateTicketNudgeExtraction(
  input: CreateTicketNudgeLLMInput,
  context: CreateTicketNudgeLLMContext,
  modelName: string,
): Promise<ProactiveNudgeOutputLenient> {
  const systemPrompt = await resolveCreateTicketPrompt();

  const credential = await orgLLMCredentialService.getCredentialByProjectId(
    context.projectId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  // The input holds sealed message bodies: built as JSON by a compose, sent as one sealed part.
  const userInput = await sealedJson(input, { workspaceId: context.workspaceId ?? '', indent: 2 });
  logLLMCallStart('CreateTicketNudge', modelName, 'ORG_LITELLM_SERVICE_ACCOUNT');
  let output: string;
  try {
    ({ content: output } = await chatCompletion({
      credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
      model: modelName,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userInput },
      ],
      ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
      options: { temperature: 0.1 },
      operation: 'CreateTicketFromMessageNudgeAgent',
    }));
  } catch (error) {
    logLLMError('CreateTicketNudge', error);
    throw new Error(`Create-ticket nudge extraction failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  const cleaned = output.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
  const jsonPayload = jsonMatch ? jsonMatch[0] : cleaned;
  return NudgeOutputSchemaLenient.parse(JSON.parse(jsonPayload));
}

export const createTicketFromMessage: NudgeDefinition<
  MessageNudgePayload,
  MessageNudgeEvaluationContext
> = {
  kind: NudgeKind.CREATE_TICKET_FROM_MESSAGE,
  mode: 'explicit',
  priority: 'medium',
  trigger: {
    subscribesTo: ['MESSAGE.SENT'],
    async lookbackHandler(event) {
      const meta = event.contextMetadata ?? {};
      const messageId = typeof meta.messageId === 'string' ? meta.messageId : undefined;
      const channelId = typeof meta.channelId === 'string' ? meta.channelId : undefined;
      const conversationId = typeof meta.conversationId === 'string' ? meta.conversationId : undefined;
      if (!messageId || !channelId || !conversationId) return false;
      return isEligibleMessage({ messageId, channelId, conversationId });
    },
  },
  direction: { from: SurfaceAreaType.MESSAGE, to: SurfaceAreaType.TICKET },

  async buildContext(payload, activityContext, runtime) {
    const base = await buildMessageNudgeContext(payload, activityContext, runtime);
    return { ...base, modelName: runtime.agentsConfig?.nudgeCreateTicketModelName };
  },

  async evaluate(
    context: MessageNudgeEvaluationContext,
    payload: MessageNudgePayload,
  ): Promise<NudgeCandidate[]> {
    const channel = await db.channel.findUnique({
      where: { id: context.message.channelId },
      select: { name: true },
    });

    const senderIds = new Set<string>([
      context.message.senderId,
      ...context.threadMessages.map((m) => m.senderId),
    ]);
    const users = await db.user.findMany({
      where: { id: { in: Array.from(senderIds) } },
      select: { id: true, name: true },
    });
    const userMap = new Map(users.map((u) => [u.id, u.name ?? 'Unknown']));
    // The event no longer carries the message's text: its sealed body is re-read by id.
    const current = await readNudgeMessageText(context.message.messageId);

    const input: CreateTicketNudgeLLMInput = {
      current_message: {
        id: context.message.messageId,
        text: current.text,
        author_user_id: context.message.senderId,
        author_display_name: userMap.get(context.message.senderId) ?? 'Unknown',
        timestamp_iso: payload.messageCreatedAt,
        channel_id: context.message.channelId,
        channel_name: channel?.name ?? 'Unknown Channel',
        thread_id: context.message.conversationId,
      },
      current_thread_messages: context.threadMessages.map((tm) => ({
        id: tm.messageId,
        text: nudgeText(tm.content),
        author_user_id: tm.senderId,
        author_display_name: userMap.get(tm.senderId) ?? 'Unknown',
        timestamp_iso: tm.createdAt.toISOString(),
      })),
      existing_project_tags: context.projectTags,
    };

    const output = await runCreateTicketNudgeExtraction(input, {
      messageId: context.message.messageId,
      channelId: context.message.channelId,
      projectId: context.message.projectId,
      workspaceId: current.workspaceId,
    }, context.modelName ?? 'glm-flash-experimental');

    const createTicketNudges = (output.nudges ?? []).filter(
      (nudge) => nudge.type === 'CREATE_TICKET',
    );

    if (createTicketNudges.length === 0) return [];

    // Fetch conversation's initialMessageId so the frontend can skip an extra query
    const conversation = await db.conversation.findUnique({
      where: { conversationId: context.message.conversationId },
      select: { initialMessageId: true },
    });

    const primaryNudge = createTicketNudges[0];
    // Fallbacks are generic: a nudge row carries no sealed message text.
    const title =
      (typeof primaryNudge.title === 'string' && primaryNudge.title.trim()) ||
      'Create a ticket';
    const description =
      (typeof primaryNudge.description === 'string' && primaryNudge.description.trim()) ||
      'No description provided.';

    const createAction = primaryNudge.suggested_actions?.find(
      (a) => a.action_type === 'CREATE_TICKET_FROM_MESSAGE',
    );
    const subticketSuggestions = createAction?.payload?.subticket_suggestions ?? [];

    const actions: ExplicitNudgeAction = {
      actionType: 'CREATE_TICKET_FROM_MESSAGE',
      actionMode: 'write',
      onSuccess: 'acted_on',
      createSurfaceLink: true,
      evidence: primaryNudge.evidence_spans ?? undefined,
      title_suggestion: title,
      description_suggestion: description,
      subticket_suggestions: subticketSuggestions,
      conversationId: context.message.conversationId,
      initialMessageId: conversation?.initialMessageId ?? context.message.messageId,
    };

    return [
      {
        title,
        description,
        priority: primaryNudge.priority ?? undefined,
        visibleTo: payload.senderId,
        actions,
      },
    ];
  },
};
