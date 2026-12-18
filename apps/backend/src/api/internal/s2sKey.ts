import { config } from '@/config/env';
import { ContractError, type CheckInput } from '@/framework/api';

/**
 * The S2S key check app.ts ran before the internal routers: `x-s2s-key` must be INTERNAL_S2S_KEY,
 * else the same 401. (Claw services hold no shared key; they sign instead.) Its own file so the
 * transformer (content.controller.ts) loads nothing else.
 */
export async function s2sKey(input: CheckInput<unknown>): Promise<void> {
  const supplied = input.headers['x-s2s-key'];
  const accepted = [config.internalS2sKey].filter(Boolean);
  if (accepted.length === 0 || !accepted.includes(String(supplied || ''))) {
    throw new ContractError(401, { error: 'Invalid or missing S2S key' });
  }
}
