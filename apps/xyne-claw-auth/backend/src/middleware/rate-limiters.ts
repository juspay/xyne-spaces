import rateLimit, { ipKeyGenerator, type RateLimitRequestHandler } from "express-rate-limit";
import type { Request, RequestHandler } from "express";
import { signedCaller } from "../lib/signed-caller.js";
import { createLogger } from "../logger.js";
import { principalOf } from "../acl/principal.js";

const log = createLogger("rate-limiters");

function clientIpKey(req: Request): string {
  return ipKeyGenerator(req.ip ?? "unknown");
}

function verifiedUserKey(req: Request): string | null {
  const header = req.headers?.["x-user-id"];
  const userId = Array.isArray(header) ? header[0] : header;
  if (userId && userId.trim()) return `user:${userId.trim()}`;
  const sessionUserId = (req as Request & { session?: { userId?: string } }).session?.userId;
  if (sessionUserId && sessionUserId.trim()) return `user:${sessionUserId.trim()}`;
  return null;
}

function identityOrIpKey(req: Request): string {
  return verifiedUserKey(req) ?? clientIpKey(req);
}

/** The signed-in user; before sign-in the session or person a signed header names, else the address. */
function requesterKey(req: Request): string {
  return verifiedUserKey(req) ?? signedCaller(req)?.person ?? clientIpKey(req);
}

/** Calls the runtime and the data plane make for runs: many at once, all from their few addresses. */
export function isRunCall(req: Request): boolean {
  const service = signedCaller(req)?.service;
  return service === "xyne-claw" || service === "xyne-claw-data-plane";
}

export function createRequesterLimiter(options: {
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  /** Whose calls aren't counted; by default a run's. */
  skip?: (req: Request) => boolean;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    keyGenerator: options.keyGenerator ?? requesterKey,
    skip: options.skip ?? isRunCall,
    message: {
      success: false,
      error: "Too many requests. Please slow down and try again shortly.",
    },
    standardHeaders: true,
    legacyHeaders: false,
  });
}

export const apiLimiter: RateLimitRequestHandler = createRequesterLimiter({ windowMs: 60 * 1000, max: 600 });

/**
 * Another service's calls that name no person: one high limit for each service, as they all come from
 * its few addresses.
 */
export const serviceCallLimiter: RateLimitRequestHandler = createRequesterLimiter({
  windowMs: 60 * 1000,
  max: 6000,
  keyGenerator: (req) => `service:${signedCaller(req)?.service}`,
});

/** One person's agent searches. */
export const agentSearchLimiter: RateLimitRequestHandler = createRequesterLimiter({ windowMs: 60 * 1000, max: 30 });

/** One run's calls to a route of the runtime's; mounted after requireAgentRun, which sets the run's principal. */
export const runCallLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  keyGenerator: (req) => {
    const p = principalOf(req);
    return p?.kind === "run" ? `run:${p.sessionId}` : clientIpKey(req);
  },
  message: { success: false, error: "This run made too many calls. Try again in a minute." },
  standardHeaders: true,
  legacyHeaders: false,
});

function personKey(req: Request): string {
  const p = principalOf(req);
  return p && p.kind !== "service" ? `person:${p.orgId}:${p.userId}` : identityOrIpKey(req);
}

/**
 * `max` calls a minute for each person, on one route or shared by a few. Mount before the route's
 * guard and after auth. A call a service makes for a person counts as theirs.
 */
export function personLimiter(max: number): RateLimitRequestHandler {
  return createRequesterLimiter({
    windowMs: 60 * 1000,
    max,
    keyGenerator: personKey,
    skip: () => false,
  });
}

/** At most `max` requests of one person at the same time on a route, for bodies held in memory. Mount after the guard. */
export function atOnceLimiter(max: number, error: string): RequestHandler {
  const open = new Map<string, number>();
  return (req, res, next) => {
    const key = personKey(req);
    const now = open.get(key) ?? 0;
    if (now >= max) {
      res.status(429).json({ success: false, error });
      return;
    }
    // The client may have left while it was being signed in: no "close" would come.
    if (res.destroyed) return;
    open.set(key, now + 1);
    res.once("close", () => {
      const left = (open.get(key) ?? 1) - 1;
      if (left > 0) open.set(key, left);
      else open.delete(key);
    });
    next();
  };
}

/** Starting a chat turn, on every chat route together. */
export const runStartLimiter: RateLimitRequestHandler = personLimiter(30);

export const publicShareLimiter: RateLimitRequestHandler = createRequesterLimiter({
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: identityOrIpKey,
});

const CLIENT_IP_SAMPLE_LIMIT = 20;
const sampledClientIps = new Set<string>();

export function sampleClientIp(req: Request): void {
  if (sampledClientIps.size >= CLIENT_IP_SAMPLE_LIMIT) return;
  const ip = req.ip ?? "unknown";
  if (sampledClientIps.has(ip)) return;
  sampledClientIps.add(ip);
  const forwarded = req.headers?.["x-forwarded-for"];
  const entries = typeof forwarded === "string" ? forwarded.split(",").length : Array.isArray(forwarded) ? forwarded.length : 0;
  log.info(`[rate-limit] client-ip sample ip=${ip} xff_entries=${entries} trust_proxy=${String(req.app?.get("trust proxy"))}`);
}

export const oauthLimiter: RateLimitRequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: identityOrIpKey,
  message: {
    success: false,
    error: "Too many sign-in attempts. Please wait a moment and try again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});
