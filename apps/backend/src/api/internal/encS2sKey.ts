import { timingSafeEqual } from 'node:crypto';
import { config } from '@/config/env';
import { ContractError, type CheckInput } from '@/framework/api';

// ─── The check of the encryption service's routes back into the backend. Only it holds ─────────
// ─── ENC_S2S_KEY for them: INTERNAL_S2S_KEY and the Claw keys are not accepted. ─────────────────

/** `x-s2s-key` must be ENC_S2S_KEY (compared in constant time), else 401. Unset key: nobody gets in. */
export async function encS2sKey(input: CheckInput<unknown>): Promise<void> {
  const expected = config.internal.encryptionS2sKey;
  const supplied = input.headers['x-s2s-key'];
  const given = Buffer.from(typeof supplied === 'string' ? supplied : '');
  const wanted = Buffer.from(expected ?? '');
  // timingSafeEqual throws on buffers of different lengths, so compare lengths first.
  if (wanted.length === 0 || given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    throw new ContractError(401, { error: 'Invalid or missing S2S key' });
  }
}
