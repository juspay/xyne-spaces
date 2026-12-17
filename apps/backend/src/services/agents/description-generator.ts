/**
 * Description Generator: a clean, one-paragraph ticket description from raw context (an email body).
 *
 * The reply becomes Ticket.description, a sealed column, so the backend never reads it: through the
 * egress gateway it comes back as the workspace stores it (chatCompletionSealed, the `summary`
 * answer: the reply stored as it is, no facts). With the gateway off it is the model's text.
 */

import type { UnreadableString } from '@xyne/spec';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { AgentsConfig } from '../../agents/config.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import type { SealedPart } from '@/services/encryption/egress';
import { chatCompletionSealed } from '@/services/llm/llmTransport';
import { buildDescriptionGeneratorUserPrompt, getDescriptionGeneratorSystemPrompt } from './prompts.js';

export interface DescriptionGeneratorContext {
  readonly userId?: string;
  readonly channelId?: string;
  /** The workspace the description is stored under (its keys seal the reply). */
  readonly workspaceId: string;
}

export interface DescriptionGeneratorInput {
  /** The raw context: plain text, or a sealed value (opened only inside the gateway's seal). */
  readonly rawContext: SealedPart;
  readonly title?: SealedPart;
  readonly maxLength?: number; // Default: 1500 characters (information-rich single paragraph)
}

export interface DescriptionGeneratorOutput {
  /** The description as the workspace stores it; never opened here. */
  readonly description: UnreadableString;
}

const TEMPERATURE = 0.3;

/** Generates a ticket description, sealed for `context.workspaceId`. */
export async function generateDescription(
  input: DescriptionGeneratorInput,
  context: DescriptionGeneratorContext,
  agentsConfig?: AgentsConfig,
): Promise<DescriptionGeneratorOutput> {
  // No dedicated CAC entry yet: this reuses the title generator's model (a similar, lightweight text agent).
  const cacConfig = agentsConfig ?? (await AgentsConfig.fetch());
  const credential = await orgLLMCredentialService.getCredentialByUserId(context.userId, OrgLLMServiceAccountPurpose.DEFAULT);
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }
  const { reply } = await chatCompletionSealed(
    {
      credential,
      model: cacConfig.titleGeneratorModelName,
      messages: [
        { role: 'system', content: getDescriptionGeneratorSystemPrompt() },
        { role: 'user', content: buildDescriptionGeneratorUserPrompt(input.rawContext, input.title, input.maxLength ?? 1500) },
      ],
      workspaceId: context.workspaceId,
      options: { temperature: TEMPERATURE },
      operation: 'description-generator',
    },
    'summary',
  );
  return { description: reply };
}
