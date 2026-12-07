import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { LotusCacService } from '@/services/lotusCac';

/** Lotus CAC config (routes/lotusCacConfig.ts before): the request's query is the lookup dimensions. */

/** GET /lotus-config: every lotus CAC key for the request dimensions. */
export const lotusConfigs = controller(api.lotusConfig.list, async (input) => {
  const result = await LotusCacService.fetchAll(input.query, input.user?.email);
  if ('error' in result) throw new ContractError(result.status, { error: result.error });
  return { configs: result.configs };
});

/** GET /lotus-config/:key */
export const lotusConfig = controller(api.lotusConfig.get, async (input) => {
  const result = await LotusCacService.fetch(input.params.key, input.query, input.user?.email);
  if ('error' in result) throw new ContractError(result.status, { error: result.error });
  return { key: result.key, config: result.config };
});
