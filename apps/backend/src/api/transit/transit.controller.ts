import { api } from '@xyne/shared';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { getEncryptionProvider } from '@/services/encryption';
import { logger } from '@/utils/logger';

/**
 * The transit-key reads on the typed framework (routes/transit.ts keeps POST /register, which
 * is rate limited): no req/res, same answers as the Express handlers they replace.
 */

const unavailable = () => new ContractError(502, { error: 'Encryption service unavailable' });

/** GET /transit/config: the client encryption config and the storage file chunk size. */
export const transitConfig = controller(api.transit.config, async () => {
  try {
    return {
      ...(await getEncryptionProvider().getClientConfig()),
      fileChunkSize: config.enc.enableStorageEncryption ? config.enc.storageFileChunkSize : 0,
    };
  } catch {
    throw unavailable();
  }
});

/**
 * GET /transit/server-keys: the encryption service's public keys. A client fetches them before
 * registering (its proof of possession is derived from them), and for a key id it has not derived
 * yet (a server key added by rotation).
 */
export const transitServerKeys = controller(api.transit.serverKeys, async (input) => {
  try {
    return await getEncryptionProvider().getTransitServerKeys();
  } catch (err) {
    logger.error('Transit server keys fetch failed', {
      userId: input.user?.id,
      error: err instanceof Error ? err.message : String(err),
    });
    throw unavailable();
  }
});
