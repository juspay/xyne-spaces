/**
 * Description Generator: a clean, one-paragraph ticket description from raw context (an email body).
 *
 * The reply becomes Ticket.description, a sealed column, so the backend never reads it: the prompt
 * goes out through the egress gateway (the context plain or sealed, opened only there), the reply
 * comes back sealed (`ticketDescription` answer) and compose takes the description out of its JSON.
 */

import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { derive, ticketDescriptionReplyTemplate, type UnreadableString } from '@xyne/spec';
import type { UnreadablePart } from '@/services/encryption/egress';
import { chatCompletionUnreadable } from '@/services/llm/llmTransport';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { readRowFacts } from '@/database/readFacts';
import { AgentsConfig } from '../../agents/config.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { buildDescriptionGeneratorUserPromptParts, getDescriptionGeneratorSystemPrompt } from './prompts.js';

export interface DescriptionGeneratorContext {
  readonly userId?: string;
  readonly channelId?: string;
}

/**
 * A ticket description from `rawContext` (plain incoming text, or a stored `emails.body`, demerge),
 * sealed for `context.workspaceId`. Null when the reply holds none.
 */
export async function generateDescriptionUnreadable(
  input: { rawContext: UnreadablePart; title?: UnreadablePart; maxLength?: number },
  context: DescriptionGeneratorContext & { workspaceId: string },
  agentsConfig?: AgentsConfig,
): Promise<UnreadableString | null> {
  const maxLength = input.maxLength ?? 1500;
  // No dedicated CAC entry yet: this reuses the title generator's model (a similar, lightweight text agent).
  const cacConfig = agentsConfig ?? (await AgentsConfig.fetch());
  const credential = await orgLLMCredentialService.getCredentialByUserId(context.userId, OrgLLMServiceAccountPurpose.DEFAULT);
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }
  const { reply } = await chatCompletionUnreadable(
    {
      credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
      model: cacConfig.titleGeneratorModelName,
      messages: [
        { role: 'system', content: getDescriptionGeneratorSystemPrompt() },
        { role: 'user', content: buildDescriptionGeneratorUserPromptParts(input.rawContext, input.title, maxLength) },
      ],
      workspaceId: context.workspaceId,
      options: { temperature: 0.3 },
      operation: 'DescriptionGenerator',
    },
    'ticketDescription',
  );
  const description = await composeSafe(
    { template: ticketDescriptionReplyTemplate, inputs: { reply, maxLength }, current: null },
    { workspaceId: context.workspaceId },
  );
  if (description.unchanged) return null;
  const { description: facts } = await readRowFacts(
    'Ticket',
    { description: description.value },
    { description: { textIsEmpty: derive.textIsEmpty } },
    context.workspaceId,
  );
  return facts?.textIsEmpty === false ? description.value : null;
}
