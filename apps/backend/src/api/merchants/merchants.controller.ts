import { api } from '@xyne/shared';
import { z } from 'zod';
import { db } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import type { AuthenticatedUser } from '@/types/express';

/** The merchant search on the typed framework: same answers as the Express handler it replaces. */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const ListMerchantsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

/**
 * GET /merchants: search merchants for the tickets Merchant ID filter.
 *
 * The table grows a row per distinct merchantId ever seen on a ticket and is never
 * pruned, so this is a bounded search (`q` + `limit`) rather than a full dump: the
 * client queries as the user types instead of holding the whole table.
 */
export const listMerchants = controller(api.merchants.list, ({ query, user }) => findMerchants(query, user));

/** POST /merchants/search: the same, with the parameters in the body. */
export const searchMerchants = controller(api.merchants.search, ({ body, user }) => findMerchants(body, user));

async function findMerchants(params: unknown, user: AuthenticatedUser | undefined) {
  try {
    if (!user?.id) {
      throw new ContractError(401, { success: false, error: 'Unauthorized' });
    }

    const parsed = ListMerchantsQuerySchema.safeParse(params);
    if (!parsed.success) {
      throw new ContractError(400, {
        success: false,
        error: 'Validation error',
        details: parsed.error.issues,
      });
    }

    const { q, limit } = parsed.data;

    const merchants = await db.merchant.findMany({
      ...(q ? { where: { mid: { contains: q, mode: 'insensitive' as const } } } : {}),
      select: { mid: true },
      orderBy: { mid: 'asc' },
      take: limit,
    });

    return {
      success: true as const,
      merchants,
      // The client shows a "refine your search" hint rather than paginating.
      hasMore: merchants.length === limit,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[MerchantRoutes] Failed to list merchants:', error);
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
}
