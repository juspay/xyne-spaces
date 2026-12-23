import type { NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit, { ipKeyGenerator, MemoryStore, type ClientRateLimitInfo, type Options, type Store } from 'express-rate-limit';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

/**
 * Every rate limit number lives in RATE_LIMITS below, one row per limit.
 *
 * A typed route names its row with `rateLimit: '<name>'`. A route that names none gets its
 * login's default from framework/api.ts (DEFAULT_RATE_LIMIT), so no route is left without a limit.
 *
t * `enforce: 'env'` blocks only when NEW_RATE_LIMIT_ENFORCE=true. Otherwise the first request over the limit
 * in a window writes one "[RATE-LIMIT] over limit" line and the request goes on. To start blocking, set
 * NEW_RATE_LIMIT_ENFORCE=true and restart the pods (no build needed). `enforce: false` always only logs.
 */

type RateLimitRow = {
  max: number;
  windowSec: number;
  /** What a count is kept for: the user, the app install, the workspace login, or the caller's IP. */
  by: 'user' | 'install' | 'login' | 'ip';
  /** 'redis' is one count across all pods; 'pod' is a count kept in each pod's memory. */
  count: 'redis' | 'pod';
  /** true always blocks; 'env' blocks only when NEW_RATE_LIMIT_ENFORCE=true, else it only logs; false only logs. */
  enforce: boolean | 'env';
  message?: object | (() => object);
};

export const RATE_LIMITS = {
  // New limits: they block only when NEW_RATE_LIMIT_ENFORCE=true, else they only log.
  default: { max: 450, windowSec: 60, by: 'user', count: 'redis', enforce: 'env' },
  claw: { max: 450, windowSec: 60, by: 'user', count: 'redis', enforce: 'env' },
  app: { max: 450, windowSec: 60, by: 'install', count: 'redis', enforce: 'env' },
  // Log only whatever the env says, until req.ip is the real client's (today it is the proxy's, so everyone would share one count); then change to 'env'.
  public: { max: 300, windowSec: 60, by: 'ip', count: 'redis', enforce: false },
  login: { max: 60, windowSec: 60, by: 'ip', count: 'redis', enforce: false },
  sessionRefresh: { max: 300, windowSec: 60, by: 'ip', count: 'redis', enforce: false },
  ai: { max: 20, windowSec: 60, by: 'user', count: 'redis', enforce: 'env' },
  activityLog: { max: 60, windowSec: 60, by: 'user', count: 'redis', enforce: 'env' },
  officeConversion: {
    max: 10,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many conversion requests. Please slow down and try again shortly.',
      timestamp: new Date().toISOString(),
    }),
  },
  chatProjects: {
    max: 60,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many project requests. Please slow down and try again shortly.',
      timestamp: new Date().toISOString(),
    }),
  },
  designShares: {
    max: 300,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many share requests. Please slow down and try again shortly.',
      timestamp: new Date().toISOString(),
    }),
  },
  aiTitle: {
    max: 15,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many title requests. Please slow down and try again shortly.',
      timestamp: new Date().toISOString(),
    }),
  },
  slackMigration: {
    max: 120,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many migration requests. Please slow down and try again shortly.',
      timestamp: new Date().toISOString(),
    }),
  },
  searchFeedback: {
    max: 5,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many feedback posts. Please wait a minute and try again.' },
  },
  tts: {
    max: 120,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many text-to-speech requests. Please slow down.',
      timestamp: new Date().toISOString(),
    }),
  },
  clawSearch: {
    max: 120,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many searches. Please slow down and try again shortly.' },
  },
  // A corpus scan or an evidence pack is up to 29 queries.
  clawScan: {
    max: 20,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many searches. Please slow down and try again shortly.' },
  },
  brainRead: {
    max: 120,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many requests to your Brain. Please slow down and try again shortly.' },
  },
  brainBuild: {
    max: 600,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many requests to your Brain. Please slow down and try again shortly.' },
  },
  brainUpload: {
    max: 30,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many requests to your Brain. Please slow down and try again shortly.' },
  },
  appWorkflow: {
    max: 300,
    windowSec: 60,
    by: 'install',
    count: 'redis',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Too many workflow requests. Please slow down and try again shortly.',
      timestamp: new Date().toISOString(),
    }),
  },
  // A folder download zips a whole folder: a few a minute per person.
  folderDownload: {
    max: 10,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { error: 'Too many folder downloads. Please wait a minute and try again.' },
  },
  // Kanban counts can group a whole workspace's tickets: a burst of them is refused.
  kanbanCounts: {
    max: 60,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { error: 'Too many requests. Please wait a minute and try again.' },
  },
  // These routes email invitees from the platform's mailbox.
  callInvite: {
    max: 20,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many call invitations. Please wait a minute and try again.' },
  },
  appCallInvite: {
    max: 20,
    windowSec: 60,
    by: 'install',
    count: 'redis',
    enforce: true,
    message: { success: false, error: 'Too many call invitations. Please wait a minute and try again.' },
  },
  webhook: {
    max: 5000,
    windowSec: 5 * 60,
    by: 'ip',
    count: 'pod',
    enforce: true,
    message: () => ({
      success: false,
      error: 'Webhook rate limit exceeded. Please try again later.',
      timestamp: new Date().toISOString(),
    }),
  },
  sdkSsoInit: {
    max: 20,
    windowSec: 5 * 60,
    by: 'ip',
    count: 'pod',
    enforce: true,
    message: () => ({ error: 'rate_limited', message: 'Too many sign-in requests. Please try again later.' }),
  },
  sdkSsoPoll: {
    max: 120,
    windowSec: 60,
    by: 'ip',
    count: 'pod',
    enforce: true,
    message: () => ({ error: 'slow_down', message: 'Polling too fast. Please slow down.' }),
  },
  sdkSsoRefresh: {
    max: 30,
    windowSec: 60,
    by: 'ip',
    count: 'pod',
    enforce: true,
    message: () => ({ error: 'rate_limited', message: 'Too many refresh requests. Please try again later.' }),
  },
  // The public SDK API (/api/sdk/v3), per user and kept apart from the user's dashboard traffic: every
  // request counts under `sdk`, a write under `sdkWrite` too (api/sdk/handler.ts sdkRouteSteps). The SDK
  // API answers a refusal in its own envelope (429 `rate_limited`), so `message` is not what it sends.
  sdk: { max: 300, windowSec: 60, by: 'user', count: 'redis', enforce: true, message: { error: 'Too many requests' } },
  sdkWrite: { max: 60, windowSec: 60, by: 'user', count: 'redis', enforce: true, message: { error: 'Too many requests' } },
  transitRegister: { max: 30, windowSec: 60, by: 'login', count: 'redis', enforce: true, message: { error: 'Too many requests' } },
  transitVerify: { max: 20, windowSec: 60, by: 'login', count: 'redis', enforce: true, message: { error: 'Too many requests' } },
  // DLP. A reveal shows a customer's hidden PII value, so a burst is worth stopping and worth
  // recording: the controller's onRateLimitBlocked hook writes one DENIED / rate_limited row per token.
  dlpReveal: {
    max: 30,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { error: 'Too many reveal requests. Please wait a minute and try again.', code: 'RATE_LIMITED' },
  },
  // Each call can run a DLP detection per value and answers "is this text PII": bounded like a reveal, with room for typing.
  formFieldFingerprint: {
    max: 60,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { error: 'Too many requests. Please wait a minute and try again.', code: 'RATE_LIMITED' },
  },
  // Each call runs the reveal decision for a token, so it is bounded like the reveal route. The limit on
  // NEW requests (10 an hour) is counted in the service, on rows: a repeat that answers "pending" must not use it up.
  dlpAccessRequest: {
    max: 30,
    windowSec: 60,
    by: 'user',
    count: 'redis',
    enforce: true,
    message: { error: 'Too many requests. Please wait a minute and try again.', code: 'RATE_LIMITED' },
  },
} as const satisfies Record<string, RateLimitRow>;

export type RateLimitName = keyof typeof RATE_LIMITS;

/** `config.rateLimit?.` has a `?.` because many tests mock config without it. */
function isEnforced(row: RateLimitRow): boolean {
  return row.enforce === true || (row.enforce === 'env' && config.rateLimit?.enforceNew === true);
}

// ─── Keys ───────────────────────────────────────────────────────────────────────

function keyOf(row: RateLimitRow, req: Request): string {
  const id =
    row.by === 'user'
      ? req.user?.id
      : row.by === 'install'
        ? (req as { auth?: { installedAppId?: string } }).auth?.installedAppId
        : row.by === 'login'
          ? (req.user?.wsa ??
            // Legacy (token without wsa): remove once every access token carries it.
            req.user?.sid ??
            req.user?.id)
          : undefined;
  return id ? `u:${id}` : `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}

// ─── Store ──────────────────────────────────────────────────────────────────────

const REDIS_TIMEOUT_MS = 200;
const REDIS_PAUSE_MS = 5000;
/** Until when Redis is skipped after a failure; shared by all stores, so the warning is at most once per pause. */
let redisPausedUntil = 0;

/**
 * Counts in Redis so all pods share one count. When Redis is not usable (not ready, slow, failing,
 * or in tests) it counts in memory instead, and never throws.
 */
class RedisStore implements Store {
  localKeys = false;
  private windowMs = 60_000;
  private readonly memory = new MemoryStore();

  constructor(private readonly name: string) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
    this.memory.init(options);
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    if (config.env === 'test' || Date.now() < redisPausedUntil) return this.memory.increment(key);
    try {
      // Imported here, not at the top: importing it opens a connection, and this file is loaded by the framework's tests and scripts.
      const { redisService } = await import('@/services/redisService');
      const client = redisService.getClient();
      if (client.status !== 'ready') return this.memory.increment(key);
      const k = `ratelimit:${this.name}:${key}`;
      const pending = client.multi().incr(k).pexpire(k, this.windowMs, 'NX').pttl(k).exec();
      pending.catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), REDIS_TIMEOUT_MS);
      });
      let results: Awaited<typeof pending>;
      try {
        results = await Promise.race([pending, timeout]);
      } finally {
        clearTimeout(timer);
      }
      if (!results || results.some(([err]) => err)) throw new Error('Redis transaction failed');
      const totalHits = Number(results[0][1]);
      const ttl = Number(results[2][1]);
      return { totalHits, resetTime: new Date(Date.now() + (ttl > 0 ? ttl : this.windowMs)) };
    } catch (err) {
      redisPausedUntil = Date.now() + REDIS_PAUSE_MS;
      logger.warn('[RATE-LIMIT] Redis unavailable, counting in memory', {
        limit: this.name,
        error: err instanceof Error ? err.message : String(err),
      });
      return this.memory.increment(key);
    }
  }

  async decrement(key: string): Promise<void> {
    try {
      await this.memory.decrement(key);
      if (config.env === 'test' || Date.now() < redisPausedUntil) return;
      const { redisService } = await import('@/services/redisService');
      const client = redisService.getClient();
      if (client.status === 'ready') await client.decr(`ratelimit:${this.name}:${key}`);
    } catch {
      // Best effort.
    }
  }

  async resetKey(key: string): Promise<void> {
    try {
      await this.memory.resetKey(key);
      if (config.env === 'test' || Date.now() < redisPausedUntil) return;
      const { redisService } = await import('@/services/redisService');
      const client = redisService.getClient();
      if (client.status === 'ready') await client.del(`ratelimit:${this.name}:${key}`);
    } catch {
      // Best effort.
    }
  }
}

// ─── Refusal and the step ───────────────────────────────────────────────────────

/**
 * express-rate-limit's `handler` for a typed route's limiter: the limiter's own 429 answer, unless
 * the request's other caller set `res.locals.onRateLimited` (the SDK API, which answers in its
 * own error envelope).
 */
export const rateLimitRefusal = (req: Request, res: Response, next: NextFunction, options: { statusCode: number; message: unknown }): void => {
  const onRateLimited = (res.locals as { onRateLimited?: (next: NextFunction) => void }).onRateLimited;
  if (onRateLimited) {
    onRateLimited(next);
    return;
  }
  const message = typeof options.message === 'function' ? (options.message as (r: Request, s: Response) => unknown)(req, res) : options.message;
  res.status(options.statusCode).send(message);
};

const steps = new Map<RateLimitName, RequestHandler>();

const blockedHooks = new Map<RateLimitName, (req: Request) => Promise<void>>();

/** Runs `hook` each time the named limit refuses a request (the answer does not wait for it). One hook per limit. */
export function onRateLimitBlocked(name: RateLimitName, hook: (req: Request) => Promise<void>): void {
  blockedHooks.set(name, hook);
}

/** The limiter for a row, built once: routes that share a name share the count. */
export function rateLimitStep(name: RateLimitName): RequestHandler {
  const cached = steps.get(name);
  if (cached) return cached;
  const row: RateLimitRow = RATE_LIMITS[name];
  const enforced = isEnforced(row);
  const limiter = rateLimit({
    windowMs: row.windowSec * 1000,
    limit: row.max,
    keyGenerator: (req) => keyOf(row, req),
    message: row.message ?? { error: 'Too many requests' },
    standardHeaders: enforced,
    legacyHeaders: false,
    passOnStoreError: true,
    ...(row.count === 'redis' ? { store: new RedisStore(name) } : {}),
    handler: (req, res, next, options) => {
      const info = (req as { rateLimit?: { used: number; limit: number } }).rateLimit;
      // The first request over the limit only, so one line per caller and window.
      if (info && info.used === info.limit + 1) {
        logger.warn('[RATE-LIMIT] over limit', {
          limit: name,
          route: req.apiContract?.key,
          by: row.by,
          userId: req.user?.id,
          installedAppId: (req as { auth?: { installedAppId?: string } }).auth?.installedAppId,
          max: row.max,
          windowSec: row.windowSec,
          blocked: enforced,
        });
      }
      if (enforced) {
        void blockedHooks.get(name)?.(req).catch(() => undefined);
        rateLimitRefusal(req, res, next, options);
      } else next();
    },
  });
  steps.set(name, limiter);
  return limiter;
}

/** The rows each request has been counted under, so a request runs each limiter once. */
const counted = new WeakMap<Request, Set<RateLimitName>>();

/** The `RateLimit-*` headers a limiter sets (standardHeaders draft-6). */
const RATE_LIMIT_HEADERS = ['RateLimit-Policy', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'] as const;

/** The `RateLimit-*` headers already on `res`, if an earlier limiter set them. */
function rateLimitHeaders(res: Response): Map<string, string> | undefined {
  if (res.getHeader('RateLimit-Remaining') === undefined) return undefined;
  const headers = new Map<string, string>();
  for (const name of RATE_LIMIT_HEADERS) {
    const value = res.getHeader(name);
    if (value !== undefined) headers.set(name, String(value));
  }
  return headers;
}

/**
 * `rateLimitStep(name)`, counted once per request: an SDK API route run from inside another
 * (`/query` or `/mutate` with an operation id that resolves to a direct route, framework/api.ts
 * runSdkRoute) passes through its steps again and is not counted twice. With `when`, only a
 * request it holds for is counted.
 *
 * When an earlier limiter has set `RateLimit-*` headers and this one lets the request through,
 * the headers left are those of the row with less remaining, so a client sees the budget it
 * runs out of first. A refusal keeps the refusing row's, with its `Retry-After`.
 */
export function rateLimitOnce(name: RateLimitName, when?: (req: Request) => boolean): RequestHandler {
  const step = rateLimitStep(name);
  return (req, res, next) => {
    if (when && !when(req)) return next();
    const seen = counted.get(req) ?? new Set<RateLimitName>();
    if (seen.has(name)) return next();
    seen.add(name);
    counted.set(req, seen);
    const earlier = rateLimitHeaders(res);
    return step(req, res, (err?: unknown) => {
      if (!err && earlier && !res.headersSent) {
        const remaining = Number(res.getHeader('RateLimit-Remaining'));
        if (!(remaining <= Number(earlier.get('RateLimit-Remaining')))) {
          for (const [header, value] of earlier) res.setHeader(header, value);
        }
      }
      next(err);
    });
  };
}
