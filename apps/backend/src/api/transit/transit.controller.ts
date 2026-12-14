import { api } from '@xyne/spec';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { config } from '@/config/env';
import { ContractError, controller, rateLimitRefusal } from '@/framework/api';
import { getEncryptionProvider, type TransitKeyOwner } from '@/services/encryption';
import { logger } from '@/utils/logger';

/**
 * The transit-key routes on the typed framework: no req/res, same answers as the Express
 * handlers they replace.
 */

const unavailable = () => new ContractError(502, { error: 'Encryption service unavailable' });

// Base64 of a 65-byte uncompressed P-256 point (leading 0x04 encodes as 'B').
const P256_POINT_BASE64 = /^B[A-Za-z0-9+/]{86}=$/;

/**
 * 30 registrations a minute per session. The SDK API serves this route too (api/sdk/direct.ts,
 * through `typedRateLimit`), with the same limiter and so the same count; there the refusal is
 * the SDK's own (`rateLimitRefusal`).
 */
const transitRegisterLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req): string =>
    req.user?.wsa ??
    // Legacy (token without wsa): remove once every access token carries it.
    req.user?.sid ??
    req.user?.id ??
    ipKeyGenerator(req.ip ?? 'unknown'),
  message: { error: 'Too many requests' },
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimitRefusal,
});

const badPublicKey = () => new ContractError(400, { error: 'Bad request', message: 'publicKey must be a base64 P-256 point' });

/** GET /transit/config: the client encryption flags and the storage file chunk size. */
export const transitConfig = controller(api.transit.config, async () => {
  try {
    const { clientEncryptionEnabled, apiClientEncryptionEnabled } = await getEncryptionProvider().getClientConfig();
    return {
      clientEncryptionEnabled,
      apiClientEncryptionEnabled,
      fileChunkSize: config.enc.enableStorageEncryption ? config.enc.storageFileChunkSize : 0,
    };
  } catch {
    throw unavailable();
  }
});

/**
 * GET /transit/server-keys: the encryption service's public keys, for a client that meets a key
 * id it has not derived yet (a server key added by rotation).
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

/**
 * POST /transit/register: the client's P-256 public key, kept by the encryption service under
 * the workspace login (the JWT `wsa`); every transit key for that login is derived from it.
 */
export const transitRegister = controller(
  api.transit.register,
  // A body that is not an object has no publicKey: the same answer as a bad one.
  { rateLimit: transitRegisterLimiter, invalidRequest: badPublicKey },
  async (input) => {
    const { wsa, sid } = input.user ?? {};
    if (!input.user || !sid) throw new ContractError(401, { error: 'Unauthorized' });

    const { publicKey } = input.body;
    if (typeof publicKey !== 'string' || !P256_POINT_BASE64.test(publicKey)) throw badPublicKey();

    const owner: TransitKeyOwner = wsa
      ? { workspaceAccessId: wsa }
      : // Legacy (token without wsa): remove once every access token carries it.
        { sessionId: sid };
    try {
      return await getEncryptionProvider().registerTransitClientKey(owner, publicKey);
    } catch (err) {
      logger.error('Transit key registration failed', {
        userId: input.user.id,
        error: err instanceof Error ? err.message : String(err),
      });
      throw unavailable();
    }
  },
);
