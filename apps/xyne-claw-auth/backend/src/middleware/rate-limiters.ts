import rateLimit, { ipKeyGenerator, type RateLimitRequestHandler } from "express-rate-limit";
import type { Request } from "express";
import { createHash } from "node:crypto";
import { SERVICE_ASSERTION_HEADER, verifyServiceAssertion, type CallerService } from "../lib/service-assertion.js";
import { CLAW_SESSION_HEADER, clawSessionToken } from "../lib/spaces-session.js";
import { createLogger } from "../logger.js";
import { principalOf } from "../acl/principal.js";

const log = createLogger("rate-limiters");

/**
 * A stable per-caller identifier taken from the Claw session token.
 *
 * The limiter is mounted at the API root, which is BEFORE any auth middleware
 * runs, so `x-user-id` is not set yet: http/routes.ts strips the inbound header
 * for every caller and only the auth middleware puts it back. Reading it there
 * always found nothing and fell through to the IP, and behind a load balancer
 * that is one bucket for every signed-in person in the company.
 *
 * The token is the one caller identity available synchronously at that point,
 * with no /me round trip. It is not proof of identity, and it does not need to
 * be: this only decides which counter to increment, and every route still
 * authenticates for real downstream. Hashed so a live session id never becomes
 * a store key or turns up in a log line.
 */
/** A Claw session token's `sid` claim, unverified; undefined when it has none. */
function tokenSession(token: string): string | undefined {
  try {
    const sid = (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { sid?: unknown }).sid;
    return typeof sid === "string" && sid ? sid : undefined;
  } catch {
    return undefined;
  }
}

function sessionKey(req: Request): string | null {
  const clawSession = req.headers ? clawSessionToken(req) : undefined;
  if (clawSession) {
    // Keyed on the session the token names (unverified), so the bucket outlives each token.
    const session = tokenSession(clawSession) ?? clawSession;
    return createHash("sha256").update(`${CLAW_SESSION_HEADER}:${session}`).digest("hex").slice(0, 24);
  }
  return null;
}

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

function requesterKey(req: Request): string {
  const verified = verifiedUserKey(req);
  if (verified) return verified;
  const session = sessionKey(req);
  if (session) return `sess:${session}`;
  return clientIpKey(req);
}

/**
 * True when the request carries a valid service assertion from one of `allow`
 * (signature, audience, lifetime, method + path, and the query when it is signed). The limiter runs before auth
 * and must stay synchronous, so the single-use jti is NOT claimed here — the
 * route's own requireService / requireAuth does that and rejects a replay. A
 * replayed assertion can at most skip this counter, never reach a handler.
 */
function hasValidServiceAssertion(req: Request, allow: readonly CallerService[]): boolean {
  const raw = req.headers?.[SERVICE_ASSERTION_HEADER];
  if (!raw) return false;
  const url = req.originalUrl || req.url || "";
  const at = url.indexOf("?");
  const [path, query] = at === -1 ? [url, ""] : [url.slice(0, at), url.slice(at + 1)];
  return typeof verifyServiceAssertion(raw, { allow, method: req.method, path, query }) !== "string";
}

/**
 * Another service's call names no user or session, so its key would be the address, one counter
 * for every person the service acts for.
 */
function isServiceCall(req: Request): boolean {
  return hasValidServiceAssertion(req, ["xyne-claw", "xyne-claw-data-plane", "xyne-spaces"]);
}

export function createRequesterLimiter(options: {
  windowMs: number;
  max: number;
  keyGenerator?: (req: Request) => string;
  /** Whose calls aren't counted; by default a service's. */
  skip?: (req: Request) => boolean;
}): RateLimitRequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    keyGenerator: options.keyGenerator ?? requesterKey,
    skip: options.skip ?? isServiceCall,
    message: {
      success: false,
      error: "Too many requests. Please slow down and try again shortly.",
    },
    standardHeaders: true,
    legacyHeaders: false,
  });
}

export const apiLimiter: RateLimitRequestHandler = createRequesterLimiter({ windowMs: 60 * 1000, max: 600 });

/** The verified person, or the run's; with the org, as an agent's own runs share one user id. */
function personKey(req: Request): string {
  const p = principalOf(req);
  return p && p.kind !== "service" ? `person:${p.orgId}:${p.userId}` : identityOrIpKey(req);
}

/**
 * `max` calls a minute per person, on one route or shared by a few. Mount after auth. A call a
 * service makes for a person counts too.
 */
export function personLimiter(max: number): RateLimitRequestHandler {
  return createRequesterLimiter({ windowMs: 60 * 1000, max, keyGenerator: personKey, skip: () => false });
}

/** Starting a chat turn, on every chat route together. */
export const runStartLimiter: RateLimitRequestHandler = personLimiter(30);

/** A run's calls under its session. Mount after requireSessionToken. */
export const sessionCallLimiter: RateLimitRequestHandler = createRequesterLimiter({
  windowMs: 60 * 1000,
  max: 600,
  keyGenerator: (req) => `run:${req.session?.sessionId}`,
  skip: () => false,
});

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
