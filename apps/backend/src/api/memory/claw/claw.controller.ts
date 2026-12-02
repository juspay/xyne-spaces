import { api } from '@xyne/shared';
import type { z } from 'zod';
import { memoryController } from '@/controllers/memoryController';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

// ─── Memory documents for Claw (/memory/claw/...) ───────────────────────────────
// The search is MemoryController.searchFor, shared with the dashboard's POST /memory/search.
// The documents live in Vespa only (no encrypted Postgres column), so the answer is not encrypted.

/** A bad body, answered as validateZod's AppError was (errorHandler's shape). */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, {
    success: false,
    error: `Validation error: ${issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', ')}`,
    timestamp: new Date().toISOString(),
  });

/** POST /memory/claw/search */
export const clawMemorySearch = controller(api.memory.claw.search, { invalidRequest }, async ({ body, user }) => {
  if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  try {
    return { success: true as const, data: await memoryController.searchFor(user.id, body) };
  } catch (error) {
    logger.error('Error searching memory documents', {
      error: error instanceof Error ? error.message : 'Unknown error',
      stack: error instanceof Error ? error.stack : undefined,
    });
    throw new ContractError(500, {
      success: false,
      error: 'Failed to search documents',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});
