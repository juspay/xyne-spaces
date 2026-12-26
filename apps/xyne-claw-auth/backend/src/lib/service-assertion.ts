/**
 * Service-to-service authentication without a shared key.
 *
 * Each service (Spaces, claw-auth, the xyne-claw runtime) holds only its own
 * ES256 private key and signs a short assertion per request; receivers hold
 * the senders' public keys. A leaked key lets an attacker act only as that one
 * service, and user identity never comes from a header: it comes from a run
 * token (runtime calls) or a Spaces delegation token (Spaces calls).
 *
 * Header `x-service-assertion: <JWT>`, typ "xyne-service+jwt", ES256, kid.
 * Claims { iss <service>, aud <service>, htm method, htu path (no query),
 *          iat, exp (≤ 60 s), jti (single use), qh (optional: SHA-256 hex of the query string,
 *          which binds it; only a bound query's facts are taken, signedQuery), bh (optional: SHA-256 hex of the
 *          body as sent: a request with another body is refused; a route whose body names whom the call is for
 *          takes only a signed one, signedBody) }.
 */

import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { CONFIG } from "../config.js";
import { claimOnce, type Claim } from "./claim-once.js";
import { createLogger } from "../logger.js";
import { enterAs } from "../acl/principal.js";
import { servicePrincipal } from "../acl/identity.js";

const log = createLogger("service-assertion");

/**
 * The other services claw-auth talks to. Never claw-auth itself: it calls its own callbacks as
 * functions (lib/run-callbacks.ts), so it neither signs for nor accepts itself.
 */
export type ServiceName = "xyne-spaces" | "xyne-claw" | "xyne-claw-data-plane" | "xyne-claw-mcp";
/** The services that may call claw-auth. The MCP service only receives from it. */
export type CallerService = Exclude<ServiceName, "xyne-claw-mcp">;
/** Services claw-auth may sign for. The vault only receives from it. */
export type Audience = ServiceName | "xyne-claw-encryption";
/** claw-auth's own name: the issuer of what it signs, the audience of what it accepts. */
export const SELF = "xyne-claw-auth";
export const SERVICE_ASSERTION_HEADER = "x-service-assertion";
export const SERVICE_ASSERTION_TYP = "xyne-service+jwt";

const LIFETIME_SECONDS = 60;
const MAX_LIFETIME_SECONDS = 120;
const CLOCK_SKEW_SECONDS = 30;
const JTI_TTL_SECONDS = MAX_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS;

const b64url = (b: Buffer | string) => (typeof b === "string" ? Buffer.from(b, "utf8") : b).toString("base64url");

function isP256(k: KeyObject): boolean {
  return k.asymmetricKeyType === "ec" && k.asymmetricKeyDetails?.namedCurve === "prime256v1";
}

// ── Signing (claw-auth as the caller) ────────────────────────────────────────

let signingCache: { pem: string; key: KeyObject | null } | null = null;

function signingKey(): KeyObject | null {
  const pem = CONFIG.clawServicePrivateKey ?? "";
  if (signingCache && signingCache.pem === pem) return signingCache.key;
  let key: KeyObject | null = null;
  if (pem) {
    try {
      const k = createPrivateKey(pem);
      if (isP256(k)) key = k;
      else log.error("[service-assertion] CLAW_SERVICE_PRIVATE_KEY must be an EC P-256 key");
    } catch (err) {
      log.error("[service-assertion] CLAW_SERVICE_PRIVATE_KEY could not be parsed:", err instanceof Error ? err.message : err);
    }
  }
  signingCache = { pem, key };
  return key;
}

export class ServiceAuthNotConfiguredError extends Error {
  readonly status = 503;
  constructor() {
    super("CLAW_SERVICE_PRIVATE_KEY not configured");
    this.name = "ServiceAuthNotConfiguredError";
  }
}

export function serviceSigningConfigured(): boolean {
  return signingKey() !== null;
}

/** An ES256 JWT of type `typ` signed with claw-auth's service key (kid CLAW_SERVICE_KEY_ID). */
export function signWithServiceKey(typ: string, payload: Record<string, unknown>): string {
  const key = signingKey();
  if (!key) throw new ServiceAuthNotConfiguredError();
  const header = { alg: "ES256", typ, kid: CONFIG.clawServiceKeyId };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  return `${input}.${b64url(sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }))}`;
}

/**
 * One-shot assertion from claw-auth to `aud` for `method path` (query string ignored).
 * `extra` adds claims, e.g. `bh` (request body hash) for the MCP service.
 */
export function signServiceAssertion(
  aud: Audience,
  method: string,
  path: string,
  extra: Record<string, string> = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  return signWithServiceKey(SERVICE_ASSERTION_TYP, {
    iss: SELF,
    aud,
    iat: now,
    exp: now + LIFETIME_SECONDS,
    jti: randomUUID(),
    htm: method.toUpperCase(),
    htu: path.split("?")[0],
    ...extra,
  });
}

/** Headers proving claw-auth is calling `url` (absolute URL or path) with `method`, and sent `body` (exactly as it is sent) if given. */
export function serviceAuthHeaders(aud: Audience, method: string, url: string, body?: string): Record<string, string> {
  const path = /^https?:\/\//i.test(url) ? new URL(url).pathname : url.split("?")[0] ?? url;
  return { [SERVICE_ASSERTION_HEADER]: signServiceAssertion(aud, method, path, body === undefined ? {} : { bh: sha256Hex(body) }) };
}

// ── Verifying (claw-auth as the receiver) ────────────────────────────────────

const publicKeyCache = new Map<string, KeyObject | null>();

function toPublicKey(pem: string): KeyObject | null {
  if (publicKeyCache.has(pem)) return publicKeyCache.get(pem) ?? null;
  let key: KeyObject | null = null;
  try {
    const k = createPublicKey(pem);
    if (isP256(k)) key = k;
  } catch {
    key = null;
  }
  publicKeyCache.set(pem, key);
  return key;
}

/** Public keys allowed to sign as each caller, by kid. Each caller has its own set. */
const CALLER_KEYS: Record<CallerService, () => Record<string, string>> = {
  "xyne-spaces": () => CONFIG.spacesDelegationPublicKeys,
  "xyne-claw": () => CONFIG.clawRuntimePublicKeys,
  "xyne-claw-data-plane": () => CONFIG.clawDataPlanePublicKeys,
};

/** Any other issuer (claw-auth itself, the MCP service) has no keys: its assertions verify nothing. */
export function issuerKey(iss: string, kid: string): KeyObject | null {
  const pem = (CALLER_KEYS as Partial<Record<string, () => Record<string, string>>>)[iss]?.()[kid];
  return pem ? toPublicKey(pem) : null;
}

function decodePart(part: string | undefined): Record<string, unknown> | null {
  if (!part) return null;
  try {
    const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface VerifiedService {
  iss: CallerService;
  jti: string;
  /** The assertion binds the request's query string (its `qh`). */
  queryBound: boolean;
  /** What the assertion says the body is (`bh`), if anything. */
  bodyHash?: string | undefined;
}

export const sha256Hex = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

/** `qh`: the SHA-256 hex of a query string (without its `?`). */
export function queryHash(query: string): string {
  return sha256Hex(query);
}

export type ServiceAssertionError =
  | "missing"
  | "malformed"
  | "wrong-type"
  | "issuer-not-allowed"
  | "unknown-key"
  | "bad-signature"
  | "wrong-audience"
  | "expired"
  | "lifetime-too-long"
  | "not-bound-to-request";

/** Verify signature, type, issuer, audience, lifetime and request binding. Replay is checked separately. */
export function verifyServiceAssertion(
  raw: unknown,
  opts: { allow: readonly CallerService[]; method: string; path: string; query?: string; now?: number },
): VerifiedService | ServiceAssertionError {
  if (typeof raw !== "string" || !raw.trim()) return "missing";
  const parts = raw.trim().split(".");
  if (parts.length !== 3) return "malformed";
  const header = decodePart(parts[0]);
  const payload = decodePart(parts[1]);
  if (!header || !payload || !parts[2]) return "malformed";
  if (header["alg"] !== "ES256" || header["typ"] !== SERVICE_ASSERTION_TYP) return "wrong-type";
  const iss = payload["iss"];
  if (typeof iss !== "string" || !(opts.allow as readonly string[]).includes(iss)) return "issuer-not-allowed";
  const kid = typeof header["kid"] === "string" ? header["kid"] : "";
  const key = kid ? issuerKey(iss, kid) : null;
  if (!key) return "unknown-key";
  const ok = verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(parts[2], "base64url"));
  if (!ok) return "bad-signature";
  if (payload["aud"] !== SELF) return "wrong-audience";
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const iat = payload["iat"];
  const exp = payload["exp"];
  if (typeof iat !== "number" || typeof exp !== "number") return "malformed";
  if (exp - iat > MAX_LIFETIME_SECONDS) return "lifetime-too-long";
  if (exp < now - CLOCK_SKEW_SECONDS || iat > now + CLOCK_SKEW_SECONDS) return "expired";
  if (payload["htm"] !== opts.method.toUpperCase() || payload["htu"] !== opts.path.split("?")[0]) return "not-bound-to-request";
  const qh = payload["qh"];
  if (qh !== undefined && qh !== queryHash(opts.query ?? "")) return "not-bound-to-request";
  const jti = payload["jti"];
  const bh = payload["bh"];
  if (typeof jti !== "string" || !jti || (bh !== undefined && typeof bh !== "string")) return "malformed";
  return { iss: iss as CallerService, jti, queryBound: qh !== undefined, bodyHash: bh };
}

/** Accept each assertion once (shared across replicas). "unavailable" when Redis can't say. */
export function claimAssertionJti(jti: string, waitMs?: number): Promise<Claim> {
  return claimOnce(`service-assertion:${jti}`, JTI_TTL_SECONDS, waitMs);
}

function requestPath(req: Request): string {
  return (req.originalUrl || req.url || "").split("?")[0] ?? "";
}

/** The request's query string as received, without its `?`. */
function requestQuery(req: Request): string {
  const url = req.originalUrl || req.url || "";
  const at = url.indexOf("?");
  return at === -1 ? "" : url.slice(at + 1);
}

/** The service that signed this request, when a route was reached through requireService. */
export function callerService(req: Request): CallerService | undefined {
  return (req as Request & { callerService?: CallerService }).callerService;
}

const boundQueries = new WeakSet<Request>();

/** Whether the request's service assertion signed its query string (qh). */
export function signedQuery(req: Request): boolean {
  return boundQueries.has(req);
}

const boundBodies = new WeakSet<Request>();

/** Whether the request's service assertion signed its body (bh). A route whose body names a person or a workspace refuses any other. */
export function signedBody(req: Request): boolean {
  return boundBodies.has(req);
}

/**
 * Verify this request's assertion once and remember the result on the request,
 * so a route-level gate and requireAuth don't both claim the same jti.
 * "missing" when the request carries no assertion at all.
 */
export async function authenticateCaller(
  req: Request,
  allow: readonly CallerService[],
  waitMs?: number,
): Promise<CallerService | "missing" | "rejected" | "unavailable"> {
  const known = callerService(req);
  if (known) return allow.includes(known) ? known : "rejected";
  const raw = req.headers[SERVICE_ASSERTION_HEADER];
  if (raw === undefined || raw === "") return "missing";
  const result = verifyServiceAssertion(raw, { allow, method: req.method, path: requestPath(req), query: requestQuery(req) });
  if (typeof result === "string") {
    log.warn(`[service-assertion] rejected (${result}) ${req.method} ${requestPath(req)}`);
    return "rejected";
  }
  // The body's bytes as received (http/parsers.ts); none for an empty body, or one no parser there reads.
  const received = (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
  if (result.bodyHash !== undefined && result.bodyHash !== sha256Hex(received)) {
    log.warn(`[service-assertion] rejected (body is not the signed one) ${req.method} ${requestPath(req)}`);
    return "rejected";
  }
  const claim = await claimAssertionJti(result.jti, waitMs);
  if (claim === "unavailable") return "unavailable";
  if (claim === "replay") {
    log.warn(`[service-assertion] replayed (${result.iss}) ${req.method} ${requestPath(req)}`);
    return "rejected";
  }
  (req as Request & { callerService?: CallerService }).callerService = result.iss;
  if (result.queryBound) boundQueries.add(req);
  if (result.bodyHash !== undefined) boundBodies.add(req);
  return result.iss;
}

/**
 * Only the listed services may call this route. Sets req.callerService.
 * 401 for a missing/invalid assertion, 503 when the replay check can't run.
 */
export const requireService = (...allow: CallerService[]) => serviceGate(allow);

function serviceGate(allow: readonly CallerService[], waitMs?: number) {
  return async function requireServiceMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    const caller = await authenticateCaller(req, allow, waitMs);
    if (caller === "unavailable") {
      res.status(503).json({ success: false, error: "Service authentication unavailable" });
      return;
    }
    if (caller === "missing" || caller === "rejected") {
      res.status(401).json({ success: false, error: "Unauthorized" });
      return;
    }
    enterAs(req, servicePrincipal(caller), next);
  };
}

/** How long the save below waits for Redis. */
const SAVE_CLAIM_WAIT_MS = 2 * 60_000;
/**
 * Routes where the data plane saves a credential it refreshed. It sends it once, and the provider
 * may have retired the stored one already, so the save waits for Redis rather than being refused.
 */
export const requireDataPlaneSave = serviceGate(["xyne-claw-data-plane"], SAVE_CLAIM_WAIT_MS);
/** Routes the xyne-claw runtime calls. */
export const requireRuntime = requireService("xyne-claw");
/** Routes the Spaces backend calls. */
export const requireSpacesService = requireService("xyne-spaces");
/** Routes more than one service calls (e.g. /internal/run/:id/cancel from Spaces, the runtime's /internal routes). */
export const requireAnyService = requireService("xyne-spaces", "xyne-claw");
