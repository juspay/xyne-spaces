/**
 * Title Generator Agent: a concise title and a ticket type from a ticket description.
 *
 * The backend reads only the ticket type (fact `ticketTitleReply` of the `ticketTitle` gateway
 * answer). The title comes back sealed under the caller's workspace (compose `replyJsonText` on
 * the sealed reply), for the route's answer step to re-encrypt for the caller.
 */
import { BaseTicketType, OrgLLMServiceAccountPurpose, type ClassifiableTicketType } from '@xyne/shared';
import { replyJsonTextTemplate, type UnreadableString } from '@xyne/spec';
import type { UnreadablePart } from '@/services/encryption/egress';
import { getTitleGeneratorSystemPrompt, buildTitleGeneratorUserPromptParts } from './prompts.js';
import { AgentsConfig } from '../../agents/config.js';
import { logLLMCallStart, logLLMError } from '../../agents/agentLogger.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { chatCompletionUnreadable } from '@/services/llm/llmTransport';
import { composeSafe } from '@/services/encryption/unreadableBuilder';

const AGENT_NAME = 'TitleGenerator';

/** A longer title is cut to this many characters, its last three '...'. */
const MAX_TITLE_LENGTH = 100;

export interface TitleGeneratorContext {
  readonly userId?: string;
  readonly channelId?: string;
  /** The workspace the title is sealed under (the caller's login workspace). */
  readonly workspaceId: string;
}

export interface TitleGeneratorInput {
  readonly description: UnreadablePart;
  readonly maxLength?: number; // Default: 100 characters
}

export interface TitleGeneratorOutput {
  /** The title, sealed for the workspace; never opened here. */
  readonly title: UnreadableString;
  readonly ticketType: ClassifiableTicketType;
}

/** Any ticket type but Release, as the model may answer it. */
function classifiableType(value: string | null | undefined): ClassifiableTicketType | null {
  const type = Object.values(BaseTicketType).find((candidate) => candidate === value);
  return type && type !== BaseTicketType.Release ? (type as ClassifiableTicketType) : null;
}

/** Generates a title (sealed for `context.workspaceId`) and a ticket type. */
export async function generateTitle(
  input: TitleGeneratorInput,
  context: TitleGeneratorContext,
  agentsConfig?: AgentsConfig,
): Promise<TitleGeneratorOutput> {
  const cacConfig = agentsConfig ?? (await AgentsConfig.fetch());
  const modelName = cacConfig.titleGeneratorModelName;
  const credential = await orgLLMCredentialService.getCredentialByUserId(context.userId, OrgLLMServiceAccountPurpose.DEFAULT);
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  logLLMCallStart(AGENT_NAME, modelName, 'ORG_LITELLM_SERVICE_ACCOUNT');
  try {
    const { reply, facts } = await chatCompletionUnreadable(
      {
        credential,
        model: modelName,
        messages: [
          { role: 'system', content: getTitleGeneratorSystemPrompt() },
          { role: 'user', content: buildTitleGeneratorUserPromptParts(input.description, input.maxLength) },
        ],
        workspaceId: context.workspaceId,
        options: { temperature: 0.3, chat_template_kwargs: { enable_thinking: false } },
        operation: 'title-generator',
      },
      'ticketTitle',
    );
    const ticketType = classifiableType(facts.ticketTitleReply?.ticketType);
    if (!facts.ticketTitleReply?.hasTitle || !ticketType) {
      throw new Error('Title generator reply failed validation: no title or no classifiable ticket type');
    }
    const title = await composeSafe(
      { template: replyJsonTextTemplate, inputs: { reply, path: ['title'], trim: true, maxLength: MAX_TITLE_LENGTH } },
      { workspaceId: context.workspaceId },
    );
    if (title.unchanged) throw new Error('Title generator: compose answered unchanged with no current value');
    return { title: title.value, ticketType };
  } catch (error) {
    logLLMError(AGENT_NAME, error);
    throw error;
  }
}
