import { api } from '@xyne/spec';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { config } from '@/config/env';
import { ContractError, controller, rateLimitRefusal } from '@/framework/api';
import { type DevicePlatform, resolveDevicePlatform } from '@/services/authSessionService';
import { getEncryptionProvider, type TransitCaller, type TransitKeyDevice } from '@/services/encryption';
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

/**
 * Per workspace login (the key is bound per `wsa`). The SDK API serves /register too
 * (api/sdk/direct.ts, through `typedRateLimit`), with the same limiter and so the same count;
 * there the refusal is the SDK's own (`rateLimitRefusal`).
 */
const workspaceLoginLimiter = (max: number) =>
  rateLimit({
    windowMs: 60 * 1000,
    max,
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

/** 30 registrations a minute per workspace login. */
const transitRegisterLimiter = workspaceLoginLimiter(30);
// Outer bound on verify/resend per workspace login; the encryption service caps attempts per code
// (5), the resend cooldown and codes per session and member on its own.
const verificationLimiter = workspaceLoginLimiter(20);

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

type TransitInput = CookieRequest & {
  user: AuthenticatedUser | undefined;
  ip: string | undefined;
  /** The access token the login verified (`req.authToken`), or the proxy; set by the framework. */
  transitCaller: TransitCaller;
  route: { method: string; path: string };
};

/**
 * The device platform sent to the encryption service, which asks for an emailed code only on
 * `web` and `electron`. A request on the SDK API (`/api/sdk/...`) is `sdk`: SDK clients cannot
 * show the code screen. Anything else is `resolveDevicePlatform`'s guess from the request headers.
 *
 * This only scopes the rollout; it is not a security boundary. A client can send headers that
 * claim mobile, and the SDK route takes the same session token as the dashboard's, so a stolen
 * access token can skip the code through either.
 */
function devicePlatform(input: TransitInput): DevicePlatform {
  return input.route.path.startsWith('/api/sdk/') ? 'sdk' : resolveDevicePlatform(input);
}

/**
 * The caller's access token: the one the login verified (the framework's `transitCaller`), never
 * picked again from the headers or cookies, so the key is bound to the login that was
 * authenticated. The encryption service reads the session, workspace login, member and email
 * from it. Refuses without a session.
 */
function transitCaller(input: TransitInput): { authToken: string; device: TransitKeyDevice } {
  const authToken = input.transitCaller.authToken;
  if (!input.user?.sid || !authToken) throw new ContractError(401, { error: 'Unauthorized' });
  const userAgent = input.headers['user-agent'];
  return { authToken, device: { platform: devicePlatform(input), userAgent, ip: input.ip } };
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
 * POST /transit/register: the client's P-256 public key with its proof of possession, for the
 * workspace login (the JWT `wsa`). The encryption service binds it to that login when the proof is
 * valid and it is already the login's key, or when the device is not web or desktop; otherwise it
 * emails a code (TRANSIT_KEY_OTP_MODE=enforce), sealed to the egress proxy so it is never readable
 * here, and the client answers with /register/verify. Each workspace's key is verified on its own.
 */
export const transitRegister = controller(
  api.transit.register,
  // A body that is not an object has no publicKey: the same answer as a bad one.
  { rateLimit: transitRegisterLimiter, invalidRequest: badPublicKey },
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
 * verified (only that key's holder can make it). On success the key is bound to the workspace login and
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
