import { api } from '@xyne/shared';
import { z } from 'zod';
import { CALL_BACKGROUNDS_KEY, backgroundEntrySchema } from '@/controllers/callBackgroundController';
import { ContractError, controller } from '@/framework/api';
import { superpositionClient } from '@/services/superpositionClient';
import { logger } from '@/utils/logger';

// ─── Call backgrounds (/calls/backgrounds) ─────────────────────────────────────

/**
 * GET /calls/backgrounds: preset backgrounds for the call background picker. Invalid entries are
 * dropped (and logged) rather than failing the whole list.
 */
export const listCallBackgrounds = controller(api.calls.backgrounds.list, async ({ user }) => {
  try {
    const workspaceId = user?.workspaceId;
    const raw = await superpositionClient.getObjectValue(CALL_BACKGROUNDS_KEY, { items: [] }, workspaceId ? { workspaceId } : {});
    const items = z.object({ items: z.array(z.unknown()) }).safeParse(raw);
    const backgrounds = (items.success ? items.data.items : []).flatMap((item) => {
      const parsed = backgroundEntrySchema.safeParse(item);
      if (!parsed.success) {
        logger.warn(`[CallBackgrounds] Skipping invalid entry in '${CALL_BACKGROUNDS_KEY}'`);
        return [];
      }
      return [parsed.data];
    });
    return { success: true as const, backgrounds };
  } catch (error) {
    logger.error('[CallBackgrounds] Failed to resolve backgrounds:', error);
    throw new ContractError(500, { success: false, error: 'Failed to load call backgrounds' });
  }
});
