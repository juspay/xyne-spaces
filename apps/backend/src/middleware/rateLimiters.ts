import type { Request } from 'express';
import rateLimit, { ipKeyGenerator, RateLimitRequestHandler, type ClientRateLimitInfo, type Store } from 'express-rate-limit';
import { redisService } from '@/services/redisService';

// General per-IP API rate limiting lives in infra (Cloud Armor), not in the app.
// Never mounted; kept commented out for reference.
// /**
//  * General rate limiter for all API endpoints
//  * Applied to: /api/auth/*, /api/tickets/*, /api/public/users/*, and all other API routes
//  * Combines API key, auth, and general API protection
//  */
// export const generalLimiter: RateLimitRequestHandler = rateLimit({
//   windowMs: 5 * 60 * 1000, // 5 minutes
//   max: 100, // General limit for all API requests
//   message: {
//     success: false,
//     error: 'Too many requests from this IP. Please try again later.',
//     timestamp: new Date().toISOString(),
//   },
//   standardHeaders: true,
//   legacyHeaders: false,
// });

/** Per-user limiter for office-document-to-PDF conversion: each request can spawn a LibreOffice process, so this caps request rate on top of the in-process concurrency cap in officeConversionService. */
export const officeConversionLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many conversion requests. Please slow down and try again shortly.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Chat-project CRUD. Keyed by user, not IP: these are authenticated routes and
 * an IP-keyed budget is shared by everyone behind one office NAT, so a busy
 * office would throttle itself. 60/minute is far above what the sidebar needs
 * — the project list is cached client-side — while still capping a loop.
 */
export const chatProjectsLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many project requests. Please slow down and try again shortly.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Per-install limiter for the workflow routes an app may call. Keyed on the install, not the
 * IP, so apps behind one egress don't share a bucket; the ceiling sits above a polling
 * client (`GET /conversations/:id` with `waitMs`) and only stops a stuck loop.
 */
export const appWorkflowLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  keyGenerator: (req): string =>
    (req as { auth?: { installedAppId?: string } }).auth?.installedAppId ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many workflow requests. Please slow down and try again shortly.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const designSharesLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many share requests. Please slow down and try again shortly.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const aiTitleLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 15,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many title requests. Please slow down and try again shortly.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/** Per-user limiter for the self-serve Slack migration API (~2 req/s/user): above polling, blocks refresh/script spam. */
export const slackMigrationLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 120,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many migration requests. Please slow down and try again shortly.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Rate limiter for webhook endpoints
 * Applied to: /api/webhooks/* and external source sync routes
 */
export const webhookLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 5000, // Allow more for legitimate webhook traffic but prevent abuse
  message: {
    success: false,
    error: 'Webhook rate limit exceeded. Please try again later.',
    timestamp: new Date().toISOString(),
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// DISABLED: route removed (POST /api/vespaSearch/related); kept for reference. Re-enable by uncommenting.
// /** Per-user limiter for the composer's related-context lookup: each call runs up to two Jev calls and four searches. The client sends one per pause in typing — a request it cancels still counts — so this sits well above steady typing and only stops a stuck loop or a script. */
// export const relatedContextLimiter: RateLimitRequestHandler = rateLimit({
//   windowMs: 60 * 1000, // 1 minute
//   max: 120,
//   keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
//   // A function, so the timestamp is when the limit was hit rather than server start.
//   message: () => ({
//     success: false,
//     error: 'Too many related-context requests. Please slow down.',
//     timestamp: new Date().toISOString(),
//   }),
//   standardHeaders: true,
//   legacyHeaders: false,
// });

// DISABLED: route removed (POST /api/vespaSearch/discussion-title); kept for reference. Re-enable by uncommenting.
// export const discussionTitleLimiter: RateLimitRequestHandler = rateLimit({
//   windowMs: 60 * 1000,
//   max: 120,
//   keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
//   message: () => ({
//     success: false,
//     error: 'Too many discussion title requests. Please slow down.',
//     timestamp: new Date().toISOString(),
//   }),
//   standardHeaders: true,
//   legacyHeaders: false,
// });

/** Per-IP limiter for starting an SDK SSO sign-in: unauthenticated, and each call writes two Redis keys. */
export const sdkSsoInitLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 20,
  keyGenerator: (req): string => ipKeyGenerator(req.ip ?? 'unknown'),
  message: () => ({
    error: 'rate_limited',
    message: 'Too many sign-in requests. Please try again later.',
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

/** Per-IP limiter for SDK SSO polling: the SDK polls every 2s, so this allows a few flows at once and stops a loop. */
export const sdkSsoPollLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 120,
  keyGenerator: (req): string => ipKeyGenerator(req.ip ?? 'unknown'),
  message: () => ({
    error: 'slow_down',
    message: 'Polling too fast. Please slow down.',
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

/** Per-IP limiter for SDK SSO refresh and sign-out: a client refreshes about once a day, so this only stops a loop or guessing. */
export const sdkSsoRefreshLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  keyGenerator: (req): string => ipKeyGenerator(req.ip ?? 'unknown'),
  message: () => ({
    error: 'rate_limited',
    message: 'Too many refresh requests. Please try again later.',
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

// DISABLED: route removed (POST /api/assistant/route); kept for reference. Re-enable by uncommenting.
// /** Per-user limiter for Ask AI routing (one Jev call per typed message). */
// export const assistantRouteLimiter: RateLimitRequestHandler = rateLimit({
//   windowMs: 60 * 1000, // 1 minute
//   max: 120,
//   keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
//   message: () => ({
//     success: false,
//     error: 'Too many assistant routing requests. Please slow down.',
//     timestamp: new Date().toISOString(),
//   }),
//   standardHeaders: true,
//   legacyHeaders: false,
// });

/** Per-user limiter for search feedback. Each post @-mentions the whole search group, so a script or a stuck key must not be able to flood them. */
export const searchFeedbackLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: {
    success: false,
    error: 'Too many feedback posts. Please wait a minute and try again.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const ttsLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 120,
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  message: () => ({
    success: false,
    error: 'Too many text-to-speech requests. Please slow down.',
    timestamp: new Date().toISOString(),
  }),
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * A limiter store in Redis, so the limit holds across all backend pods (the default store counts
 * per pod, which multiplies the limit by the number of pods). One counter per key and window.
 * When Redis cannot be reached the request fails: these limits guard PII routes.
 */
function redisLimitStore(name: string): Store {
  let windowMs = 60 * 1000;
  const keyOf = (key: string): string => `ratelimit:${name}:${key}`;
  const client = () => redisService.getClient(); // throws when Redis is not connected
  return {
    init(options) {
      windowMs = options.windowMs;
    },
    async increment(key): Promise<ClientRateLimitInfo> {
      const redis = client();
      const totalHits = await redis.incr(keyOf(key));
      let ttl = await redis.pttl(keyOf(key));
      if (totalHits === 1 || ttl < 0) {
        await redis.pexpire(keyOf(key), windowMs);
        ttl = windowMs;
      }
      return { totalHits, resetTime: new Date(Date.now() + ttl) };
    },
    async decrement(key) {
      await client().decr(keyOf(key));
    },
    async resetKey(key) {
      await client().del(keyOf(key));
    },
  };
}

/**
 * Per-user limiter for DLP reveal (`POST /dlp/reveal`): 30 requests a minute. A reveal shows a
 * customer's hidden PII value, so a burst is worth stopping and worth recording: `onLimited`
 * writes one DENIED / rate_limited row to the reveal log per token asked for.
 */
export function makeDlpRevealLimiter(onLimited: (req: Request) => Promise<void>): RateLimitRequestHandler {
  return rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    store: redisLimitStore('dlp-reveal'),
    keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      void onLimited(req)
        .catch(() => undefined)
        .finally(() => {
          res.status(429).json({ error: 'Too many reveal requests. Please wait a minute and try again.', code: 'RATE_LIMITED' });
        });
    },
  });
}

/**
 * POST /dlp/access-requests, per user. Each call runs the reveal decision for a token, so it is
 * bounded like the reveal route. The limit on NEW requests (10 an hour) is counted in the
 * service, on rows: a repeat that answers "pending" must not use it up.
 */
export const dlpAccessRequestLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  store: redisLimitStore('dlp-access-requests'),
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a minute and try again.', code: 'RATE_LIMITED' },
});

/**
 * POST /form-field-values/fingerprints, per user. Each call can run a DLP detection per value and
 * answers "is this text PII", so it is bounded like the reveal route, with room for typing.
 */
export const formFieldFingerprintLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  store: redisLimitStore('dlp-fingerprints'),
  keyGenerator: (req): string => req.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a minute and try again.', code: 'RATE_LIMITED' },
});
