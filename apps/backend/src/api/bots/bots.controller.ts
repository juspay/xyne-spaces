import { api } from '@xyne/shared';
import { botCatalog } from '@/bots/unified/index.js';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

/** The unified bot catalog (unifiedBotController before): listing and one bot. Chat and execute stay untyped (streaming). */

type Scope = 'conversation' | 'thread' | 'dm' | 'all';

/** GET /bots?scope=&q= : a search, the bots of a scope, or all. */
export const listBots = controller(api.bots.list, async (input) => {
  try {
    const { scope, q } = input.query;
    const bots = q ? botCatalog.search(q) : scope ? botCatalog.getByScope(scope as Scope) : botCatalog.getAll();
    const botInfos = bots.map((entry) => ({
      id: entry.definition.id,
      name: entry.definition.name,
      email: entry.definition.email,
      picture: entry.definition.picture,
      description: entry.definition.description,
      scope: entry.definition.scope,
      runtimeType: entry.definition.runtimeType,
      interactionMode: entry.definition.interactionMode ?? 'execute',
      dbUserId: entry.dbUserId,
    }));
    return { success: true as const, data: { bots: botInfos, totalCount: botInfos.length } };
  } catch (error) {
    logger.error('[UnifiedBotController] Error listing bots:', error);
    throw new ContractError(500, { success: false, error: 'Failed to list bots' });
  }
});

/** GET /bots/:botId */
export const getBot = controller(api.bots.get, async (input) => {
  const { botId } = input.params;
  let entry: ReturnType<typeof botCatalog.getById>;
  try {
    entry = botCatalog.getById(botId);
  } catch (error) {
    logger.error('[UnifiedBotController] Error getting bot:', error);
    throw new ContractError(500, { success: false, error: 'Failed to get bot' });
  }
  if (!entry) throw new ContractError(404, { success: false, error: `Bot not found: ${botId}` });
  return {
    success: true as const,
    data: {
      id: entry.definition.id,
      name: entry.definition.name,
      email: entry.definition.email,
      picture: entry.definition.picture,
      description: entry.definition.description,
      scope: entry.definition.scope,
      runtimeType: entry.definition.runtimeType,
      dbUserId: entry.dbUserId,
    },
  };
});
