import type { z } from 'zod';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { rewriteEmailText } from '@/agents/email-quick-rewrite/index';
import { generateTitle } from '@/services/agents/title-generator';
import { logger } from '@/utils/logger';

/** Ticket titles and desk-composer rewrites (aiController before). */

const invalidRequest = (issues: z.core.$ZodIssue[]) => new ContractError(400, { error: issues[0]?.message ?? 'Invalid request' });

/** POST /ai/generate-title: a ticket title and type from its description. */
export const generateTicketTitle = controller(api.ai.generateTitle, { invalidRequest }, async ({ body, derived, user }) => {
  // The title is sealed under the login's workspace; the answer step re-encrypts it for the caller.
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'User not authenticated' });
  const descriptionLength = derived?.fields.description?.textLength;
  if (!body.description || descriptionLength === undefined) {
    throw new ContractError(400, { error: 'Description is required and must be a string' });
  }
  if (descriptionLength < 5) throw new ContractError(400, { error: 'Description must be at least 5 characters' });
  try {
    const result = await generateTitle({ description: body.description, maxLength: body.maxLength ?? 100 }, { userId: user.id, workspaceId });
    return { title: result.title, ticketType: result.ticketType };
  } catch (error) {
    logger.error('[AI] generate-title failed', { error: error instanceof Error ? error.message : error });
    throw new ContractError(500, { error: 'Failed to generate title', message: 'An unexpected error occurred. Please try again later.' });
  }
});

/** POST /ai/rewrite-email: the desk composer's rewrite of a draft. */
export const rewriteEmail = controller(api.ai.rewriteEmail, { invalidRequest }, async ({ body, user }) => {
  // The rewrite is sealed under the login's workspace; the answer step re-encrypts it for the caller.
  const workspaceId = user?.workspaceId;
  if (!workspaceId) throw new ContractError(401, { error: 'User not authenticated' });
  try {
    return await rewriteEmailText({ query: body.query }, { userId: user.id, workspaceId });
  } catch (error) {
    logger.error('[AI] rewrite-email failed', { error: error instanceof Error ? error.message : error });
    throw new ContractError(500, { error: 'Failed to rewrite email', message: 'An unexpected error occurred. Please try again later.' });
  }
});
