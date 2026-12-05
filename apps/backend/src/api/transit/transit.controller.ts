import { api } from '@xyne/shared';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { config } from '@/config/env';
import { ContractError, controller } from '@/framework/api';
import { LAST_WORKSPACE_COOKIE, workspaceTokenCookieName } from '@/services/accessTokenService';
import { resolveDevicePlatform } from '@/services/authSessionService';
import { getEncryptionProvider, type TransitKeyDevice } from '@/services/encryption';
import { deliverSealedEmail } from '@/services/transitKeyEmailDelivery';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';
import type { CookieRequest } from '@/utils/publicUrls';

/**
 * The transit-key routes on the typed framework: no req/res, same answers as the Express
 * handlers they replace.
 */

const unavailable = () => new ContractError(502, { error: 'Encryption service unavailable' });

// Base64 of a 65-byte uncompressed P-256 point (leading 0x04 encodes as 'B').
const P256_POINT_BASE64 = /^B[A-Za-z0-9+/]{86}=$/;

/** A PoP or sealed code: `ENC:v1|tk-<n>|<base64>` of a small JSON object. */
const MAX_PROOF_LENGTH = 4096;

const sessionLimiter = (max: number) =>
  rateLimit({
    windowMs: 60 * 1000,
    max,
    keyGenerator: (req): string => req.user?.sid ?? req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
    message: { error: 'Too many requests' },
    standardHeaders: true,
    legacyHeaders: false,
  });

const registerLimiter = sessionLimiter(30);
// Outer bound on verify/resend per session; the encryption service caps attempts per code (5),
// the resend cooldown and codes per session and member on its own.
const verificationLimiter = sessionLimiter(20);

const badPublicKey = () => new ContractError(400, { error: 'Bad request', message: 'publicKey must be a base64 P-256 point' });
const badChallenge = () => new ContractError(400, { error: 'Bad request', message: 'challengeId and sealedCode are required' });
const badChallengeId = () => new ContractError(400, { error: 'Bad request', message: 'challengeId is required' });

const challengeExpired = { error: 'Verification code expired', code: 'TRANSIT_KEY_CHALLENGE_EXPIRED' };
const dailyLimit = { error: 'Too many verification codes, try again later', code: 'TRANSIT_KEY_VERIFICATION_LIMIT' };
const emailFailed = { error: 'Could not send the verification code', code: 'TRANSIT_KEY_CODE_EMAIL_FAILED' };
const codeCooldown = { error: 'Wait a few seconds before requesting another code', code: 'TRANSIT_KEY_CODE_COOLDOWN' };

const optionalString = (value: unknown, max: number): string | undefined | null =>
  value === undefined || value === null ? undefined : typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
const challengeIdOf = (value: unknown): string | null => (typeof value === 'string' && value && value.length <= 64 ? value : null);

type TransitInput = CookieRequest & { user: AuthenticatedUser | undefined; ip: string | undefined };

/**
 * The caller's access token (the workspace token cookie the login read, workspace from
 * `x-workspace-id` else the last workspace cookie) and device, for the encryption service, which
 * reads the session, member and email from the token. Refuses without a session.
 */
function transitCaller(input: TransitInput): { authToken: string; device: TransitKeyDevice } {
  const workspaceHeader = input.headers['x-workspace-id'];
  const workspaceId = (typeof workspaceHeader === 'string' ? workspaceHeader : undefined) || input.cookies?.[LAST_WORKSPACE_COOKIE];
  const authToken = workspaceId ? input.cookies?.[workspaceTokenCookieName(workspaceId)] : undefined;
  if (!input.user?.sid || !authToken) throw new ContractError(401, { error: 'Unauthorized' });
  const userAgent = input.headers['user-agent'];
  return { authToken, device: { platform: resolveDevicePlatform(input), userAgent, ip: input.ip } };
}

/** An encryption service failure: its 401 (a token it does not accept) as is, else 502. */
function serviceFailure(what: string, input: TransitInput, err: unknown): ContractError {
  logger.error(`Transit ${what} failed`, { userId: input.user?.id, error: err instanceof Error ? err.message : String(err) });
  if ((err as { status?: unknown })?.status === 401) return new ContractError(401, { error: 'Unauthorized' });
  return unavailable();
}

/** Sends the sealed code email; on failure the challenge is dropped (the next attempt issues a new code) and false is returned. */
async function deliverOrDiscard(authToken: string, challengeId: string, sealedEmail: string | undefined): Promise<boolean> {
  if ((await deliverSealedEmail(sealedEmail)) !== 'failed') return true;
  await getEncryptionProvider()
    .discardTransitKeyChallenge({ authToken, challengeId })
    .catch((err: unknown) => logger.error('Transit key challenge discard failed', { error: err instanceof Error ? err.message : String(err) }));
  return false;
}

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

/**
 * POST /transit/register: the client's P-256 public key with its proof of possession. The
 * encryption service binds it to the auth session when the proof is valid and it is already the
 * session's key, or when the device is not web or desktop; otherwise it emails a code
 * (TRANSIT_KEY_OTP_MODE=enforce), sealed to the egress proxy so it is never readable here, and the
 * client answers with /register/verify.
 */
export const transitRegister = controller(
  api.transit.register,
  // A body that is not an object has no publicKey: the same answer as a bad one.
  { rateLimit: registerLimiter, invalidRequest: badPublicKey },
  async (input) => {
    const ctx = transitCaller(input);
    const { publicKey, pop: rawPop } = input.body;
    if (typeof publicKey !== 'string' || !P256_POINT_BASE64.test(publicKey)) throw badPublicKey();
    const pop = optionalString(rawPop, MAX_PROOF_LENGTH);
    if (pop === null) throw new ContractError(400, { error: 'Bad request', message: 'pop must be a string' });

    let result;
    try {
      result = await getEncryptionProvider().registerTransitKey({ ...ctx, clientKey: publicKey, pop });
    } catch (err) {
      throw serviceFailure('key registration', input, err);
    }
    switch (result.status) {
      case 'registered':
        return result.serverKeys;
      case 'verification_required':
        if (!(await deliverOrDiscard(ctx.authToken, result.challengeId, result.sealedEmail))) throw new ContractError(502, emailFailed);
        throw new ContractError(403, {
          error: 'This device must be verified before it can access encrypted data. Enter the 6-digit code sent to your email.',
          code: 'TRANSIT_KEY_VERIFICATION_REQUIRED',
          challengeId: result.challengeId,
          maskedEmail: result.maskedEmail,
          expiresAt: result.expiresAt,
          fingerprint: result.fingerprint,
        });
      case 'cooldown':
        throw new ContractError(429, codeCooldown);
      case 'daily_cap':
        throw new ContractError(429, dailyLimit);
      case 'email_failed':
        throw new ContractError(502, emailFailed);
    }
  },
);

/**
 * POST /transit/register/verify: the emailed code, sealed by the client with the key being
 * verified (only that key's holder can make it). On success the key is bound to the session and
 * the server keys come back.
 */
export const transitRegisterVerify = controller(
  api.transit.registerVerify,
  { rateLimit: verificationLimiter, invalidRequest: badChallenge },
  async (input) => {
    const { authToken } = transitCaller(input);
    const challengeId = challengeIdOf(input.body.challengeId);
    const { sealedCode } = input.body;
    if (!challengeId || typeof sealedCode !== 'string' || !sealedCode || sealedCode.length > MAX_PROOF_LENGTH) throw badChallenge();

    let result;
    try {
      result = await getEncryptionProvider().verifyTransitKey({ authToken, challengeId, sealedCode });
    } catch (err) {
      throw serviceFailure('key verification', input, err);
    }
    switch (result.status) {
      case 'verified':
        return result.serverKeys;
      case 'wrong_code':
        throw new ContractError(400, { error: 'Invalid verification code', code: 'TRANSIT_KEY_CODE_INVALID', attemptsLeft: result.attemptsLeft });
      case 'expired':
        throw new ContractError(410, challengeExpired);
      case 'locked':
        throw new ContractError(429, { error: 'Too many wrong codes', code: 'TRANSIT_KEY_CHALLENGE_LOCKED' });
    }
  },
);

/**
 * POST /transit/register/resend: a new code for a pending challenge. The challenge is replaced:
 * the client continues with the returned challengeId, and the previous code stops working.
 */
export const transitRegisterResend = controller(
  api.transit.registerResend,
  { rateLimit: verificationLimiter, invalidRequest: badChallengeId },
  async (input) => {
    const ctx = transitCaller(input);
    const challengeId = challengeIdOf(input.body.challengeId);
    if (!challengeId) throw badChallengeId();

    let result;
    try {
      result = await getEncryptionProvider().resendTransitKeyCode({ ...ctx, challengeId });
    } catch (err) {
      throw serviceFailure('code resend', input, err);
    }
    switch (result.status) {
      case 'sent':
        if (!(await deliverOrDiscard(ctx.authToken, result.challengeId, result.sealedEmail))) throw new ContractError(502, emailFailed);
        return { challengeId: result.challengeId, expiresAt: result.expiresAt };
      case 'expired':
        throw new ContractError(410, challengeExpired);
      case 'cooldown':
        throw new ContractError(429, { error: 'Wait before requesting another code', code: 'TRANSIT_KEY_RESEND_COOLDOWN' });
      case 'daily_cap':
        throw new ContractError(429, dailyLimit);
      case 'email_failed':
        throw new ContractError(502, emailFailed);
    }
  },
);
