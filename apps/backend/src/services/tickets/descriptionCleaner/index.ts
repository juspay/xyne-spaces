import { logger } from '@/utils/logger';
import { cleanTicketDescriptionHtml } from './htmlCleaner';
import { cleanTicketDescriptionWithLlm } from '@/agents/ticket-cleaning-and-themes';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { OrgLLMServiceAccountPurpose, ChannelType } from '@xyne/shared';
import { UnreadableString, derive } from '@xyne/spec';
import { readRowFacts } from '@/database/readFacts';
import { shaped } from '@/services/llm/unreadablePrompt';

export interface TicketDescriptionCleanerResult {
  description_clean: string;
  description_images: string[];
  usedLlm: boolean;
  llmError?: string;
}

export async function descCleaner(
  rawHtml: string,
  title?: string,
  channelType?: ChannelType | null,
  projectId?: string | null,
): Promise<TicketDescriptionCleanerResult> {
  const { cleaned, images } = cleanTicketDescriptionHtml(rawHtml || '');
  if (!cleaned) {
    return { description_clean: '', description_images: images, usedLlm: false };
  }
  const credential = await orgLLMCredentialService.getCredentialByProjectId(
    projectId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );
  const shouldUseLlm = Boolean(credential) && channelType === ChannelType.EMAIL;

  if (!shouldUseLlm) {
    return { description_clean: cleaned, description_images: images, usedLlm: false };
  }

  const input = {
    title: title || '',
    description: cleaned,
    description_images: images,
  };

  try {
    const result = await cleanTicketDescriptionWithLlm(input, { projectId: projectId! });
    return {
      description_clean: result.description || cleaned,
      description_images: images,
      usedLlm: true,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.warn('[TicketDescriptionCleaner] LLM call failed, falling back to HTML clean', {
      error: errorMessage,
    });
    return {
      description_clean: cleaned,
      description_images: images,
      usedLlm: false,
      llmError: errorMessage,
    };
  }
}

/**
 * descCleaner for a stored (sealed) description, LLM path only: the description's HTML is
 * stripped inside the compose that builds the prompt (the html-to-text cleaning and image
 * extraction need the text, so they are not run: `description_images` is empty). The model's
 * answer is the cleaned text. No LLM (no credential, empty description, a failed call) is
 * `usedLlm: false` with the reason, as descCleaner reports it.
 */
export async function descCleanerSealed(
  description: UnreadableString,
  /** The ticket's title as stored (sealed). */
  title: UnreadableString,
  projectId: string | null,
  workspaceId: string,
): Promise<TicketDescriptionCleanerResult> {
  const facts = await readRowFacts('Ticket', { description }, { description: { textIsEmpty: derive.textIsEmpty } }, workspaceId);
  if (facts.description?.textIsEmpty !== false) {
    return { description_clean: '', description_images: [], usedLlm: false, llmError: 'empty_description' };
  }
  const credential = await orgLLMCredentialService.getCredentialByProjectId(
    projectId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );
  if (!credential || !projectId) {
    return { description_clean: '', description_images: [], usedLlm: false, llmError: 'llm_not_configured' };
  }

  try {
    const result = await cleanTicketDescriptionWithLlm(
      { title: title || '', description: shaped(description, { steps: ['stripHtml'] }), description_images: [] },
      { projectId, workspaceId },
    );
    return { description_clean: result.description, description_images: [], usedLlm: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.warn('[TicketDescriptionCleaner] LLM call failed', { error: errorMessage });
    return { description_clean: '', description_images: [], usedLlm: false, llmError: errorMessage };
  }
}
