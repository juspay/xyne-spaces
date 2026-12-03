import { Router, type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { resolveDevicePlatform } from '@/services/authSessionService';
import { getEncryptionProvider, type TransitKeyDevice } from '@/services/encryption';
import { deliverSealedEmail } from '@/services/transitKeyEmailDelivery';
import { logger } from '@/utils/logger';

const router = Router();

// Base64 of a 65-byte uncompressed P-256 point (leading 0x04 encodes as 'B').
const P256_POINT_BASE64 = /^B[A-Za-z0-9+/]{86}=$/;
/** A PoP or sealed code: `ENC:v1|tk-<n>|<base64>` of a small JSON object. */
const MAX_PROOF_LENGTH = 4096;

const sessionKey = (req: Request): string => req.user?.sid ?? req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown');

const registerLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: sessionKey,
  message: { error: 'Too many requests' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Outer bound on verify/resend per session; the encryption service caps attempts per code (5),
// the resend cooldown (60 s) and codes per day on its own.
const verificationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  keyGenerator: sessionKey,
  message: { error: 'Too many requests' },
  standardHeaders: true,
  legacyHeaders: false,
});

function serviceUnavailable(res: Response, what: string, req: Request, err: unknown): void {
  logger.error(`Transit ${what} failed`, {
    userId: req.user?.id,
    error: err instanceof Error ? err.message : String(err),
  });
  // The encryption service answers 401 for a token it does not accept.
  if ((err as { status?: unknown })?.status === 401) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  res.status(502).json({ error: 'Encryption service unavailable' });
}

// The router is mounted behind authMiddleware.authenticate. Typed routes: GET /config and
// GET /server-keys moved to src/api/transit (contracts in @xyne/shared). Not moved: register,
// register/verify and register/resend (rate limited).

/**
 * The caller's access token and device, for the encryption service; null without a session. The
 * address the code goes to is the token's own `email` claim, read by the encryption service.
 */
function caller(req: Request): { authToken: string; device: TransitKeyDevice } | null {
  if (!req.user?.sid || !req.authToken) return null;
  return {
    authToken: req.authToken,
    device: { platform: resolveDevicePlatform(req), userAgent: req.headers['user-agent'], ip: req.ip },
  };
}

function unauthorized(res: Response): void {
  res.status(401).json({ error: 'Unauthorized' });
}

const optionalString = (value: unknown, max: number): string | undefined | null =>
  value === undefined || value === null ? undefined : typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;

const challengeExpired = { error: 'Verification code expired', code: 'TRANSIT_KEY_CHALLENGE_EXPIRED' };
const dailyLimit = { error: 'Too many verification codes, try again later', code: 'TRANSIT_KEY_VERIFICATION_LIMIT' };
const emailFailed = { error: 'Could not send the verification code', code: 'TRANSIT_KEY_CODE_EMAIL_FAILED' };
const codeCooldown = { error: 'Wait a few seconds before requesting another code', code: 'TRANSIT_KEY_CODE_COOLDOWN' };

/**
 * Sends the sealed code email; on failure the challenge is dropped so the next attempt issues a
 * new code, and false is returned.
 */
async function deliverOrDiscard(authToken: string, challengeId: string, sealedEmail: string | undefined): Promise<boolean> {
  const delivery = await deliverSealedEmail(sealedEmail);
  if (delivery !== 'failed') return true;
  await getEncryptionProvider()
    .discardTransitKeyChallenge({ authToken, challengeId })
    .catch((err: unknown) => logger.error('Transit key challenge discard failed', { error: err instanceof Error ? err.message : String(err) }));
  return false;
}

// The client's P-256 public key with its proof of possession. The encryption service binds it to
// the auth session when the proof is valid and it is already the session's key, or when the device
// is not web or desktop; otherwise it emails a code (TRANSIT_KEY_OTP_MODE=enforce), sealed to the
// egress proxy so it is never readable here, and the client answers with /register/verify.
router.post('/register', registerLimiter, async (req: Request, res: Response) => {
  const ctx = caller(req);
  if (!ctx) return unauthorized(res);

  const { publicKey, pop: rawPop } = req.body as { publicKey?: unknown; pop?: unknown };
  if (typeof publicKey !== 'string' || !P256_POINT_BASE64.test(publicKey)) {
    res.status(400).json({ error: 'Bad request', message: 'publicKey must be a base64 P-256 point' });
    return;
  }
  const pop = optionalString(rawPop, MAX_PROOF_LENGTH);
  if (pop === null) {
    res.status(400).json({ error: 'Bad request', message: 'pop must be a string' });
    return;
  }

  try {
    const result = await getEncryptionProvider().registerTransitKey({ ...ctx, clientKey: publicKey, pop });
    switch (result.status) {
      case 'registered':
        res.json(result.serverKeys);
        return;
      case 'verification_required':
        if (!(await deliverOrDiscard(ctx.authToken, result.challengeId, result.sealedEmail))) {
          res.status(502).json(emailFailed);
          return;
        }
        res.status(403).json({
          error: 'This device must be verified before it can access encrypted data. Enter the 6-digit code sent to your email.',
          code: 'TRANSIT_KEY_VERIFICATION_REQUIRED',
          challengeId: result.challengeId,
          maskedEmail: result.maskedEmail,
          expiresAt: result.expiresAt,
          fingerprint: result.fingerprint,
        });
        return;
      case 'cooldown':
        res.status(429).json(codeCooldown);
        return;
      case 'daily_cap':
        res.status(429).json(dailyLimit);
        return;
      case 'email_failed':
        res.status(502).json(emailFailed);
        return;
    }
  } catch (err) {
    serviceUnavailable(res, 'key registration', req, err);
  }
});

// The emailed code, sealed by the client with the key being verified (only that key's holder can
// make it). On success the key is bound to the session and the server keys come back.
router.post('/register/verify', verificationLimiter, async (req: Request, res: Response) => {
  const ctx = caller(req);
  if (!ctx) return unauthorized(res);

  const { challengeId, sealedCode } = req.body as { challengeId?: unknown; sealedCode?: unknown };
  if (typeof challengeId !== 'string' || !challengeId || challengeId.length > 64 || typeof sealedCode !== 'string' || !sealedCode || sealedCode.length > MAX_PROOF_LENGTH) {
    res.status(400).json({ error: 'Bad request', message: 'challengeId and sealedCode are required' });
    return;
  }

  try {
    const result = await getEncryptionProvider().verifyTransitKey({ authToken: ctx.authToken, challengeId, sealedCode });
    switch (result.status) {
      case 'verified':
        res.json(result.serverKeys);
        return;
      case 'wrong_code':
        res.status(400).json({ error: 'Invalid verification code', code: 'TRANSIT_KEY_CODE_INVALID', attemptsLeft: result.attemptsLeft });
        return;
      case 'expired':
        res.status(410).json(challengeExpired);
        return;
      case 'locked':
        res.status(429).json({ error: 'Too many wrong codes', code: 'TRANSIT_KEY_CHALLENGE_LOCKED' });
        return;
    }
  } catch (err) {
    serviceUnavailable(res, 'key verification', req, err);
  }
});

// A new code for a pending challenge. The challenge is replaced: the client continues with the
// returned challengeId, and the previous code stops working.
router.post('/register/resend', verificationLimiter, async (req: Request, res: Response) => {
  const ctx = caller(req);
  if (!ctx) return unauthorized(res);

  const { challengeId } = req.body as { challengeId?: unknown };
  if (typeof challengeId !== 'string' || !challengeId || challengeId.length > 64) {
    res.status(400).json({ error: 'Bad request', message: 'challengeId is required' });
    return;
  }

  try {
    const result = await getEncryptionProvider().resendTransitKeyCode({ ...ctx, challengeId });
    switch (result.status) {
      case 'sent':
        if (!(await deliverOrDiscard(ctx.authToken, result.challengeId, result.sealedEmail))) {
          res.status(502).json(emailFailed);
          return;
        }
        res.json({ challengeId: result.challengeId, expiresAt: result.expiresAt });
        return;
      case 'expired':
        res.status(410).json(challengeExpired);
        return;
      case 'cooldown':
        res.status(429).json({ error: 'Wait before requesting another code', code: 'TRANSIT_KEY_RESEND_COOLDOWN' });
        return;
      case 'daily_cap':
        res.status(429).json(dailyLimit);
        return;
      case 'email_failed':
        res.status(502).json(emailFailed);
        return;
    }
  } catch (err) {
    serviceUnavailable(res, 'code resend', req, err);
  }
});

export default router;
