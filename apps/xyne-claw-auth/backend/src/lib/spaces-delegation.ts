/**
 * Spaces delegation tokens: how claw-auth learns WHICH user a Spaces backend
 * call is for, without trusting a caller-chosen header. Only Spaces' per-request
 * kind counts (typ `xyne-spaces-delegation+jwt`): no other Spaces token, though
 * they share one signing key (a session token is addressed to Spaces itself;
 * an event token authenticates one event delivery, verifySpacesEvent below).
 *
 * The Spaces backend signs a short-lived ES256 JWT for one user and one action
 * with a private key only it holds; claw-auth verifies it with the matching
 * public key (SPACES_DELEGATION_PUBLIC_KEYS). Holding the shared S2S key, or
 * this service's own config, is not enough to produce one.
 *
 * Claims:
 *   typ  "xyne-spaces-delegation+jwt" (header)
 *   iss  "xyne-spaces"
 *   aud  "xyne-claw-auth"
 *   sub  Spaces user id the call is for
 *   ws   Spaces workspace id (optional)
 *   sorg / wss / sorgn  that workspace's Spaces org id, status and org name, from Spaces' own database (with ws):
 *        claw-auth registers or confirms the workspace's mapping from them (lib/spaces-mapping.ts)
 *   prp  what the call is for, e.g. "agent-chat:messages" (logged, not enforced yet)
 *   iat / exp  at most MAX_LIFETIME_SECONDS apart
 *   jti  unique id; accepted once (the caller claims it)
 *   htm / htu / bh  the request it is for: method, path and query, SHA-256 of
 *        the exact body (hex). Always required and checked.
 */

import { createHash } from "node:crypto";
import { compactVerify, importSPKI, jwtVerify, decodeProtectedHeader, type CryptoKey, type JWTPayload } from "jose";
import { z } from "zod";
import { CONFIG } from "../config.js";

export const DELEGATION_HEADER = "x-spaces-delegation";
export const DELEGATION_ISSUER = "xyne-spaces";
export const DELEGATION_AUDIENCE = "xyne-claw-auth";
export const DELEGATION_TYP = "xyne-spaces-delegation+jwt";
/** The Claw session token (Spaces claw/sessionToken.ts). */
export const SESSION_TYP = "xyne-claw-session+jwt";
const MAX_LIFETIME_SECONDS = 600;
const CLOCK_TOLERANCE_SECONDS = 30;

export interface SpacesDelegation {
  spacesUserId: string;
  workspaceId?: string;
  /** What Spaces says about workspaceId (its org and status), when the token carries it. */
  workspace?: { spacesOrgId: string; status: string | undefined; spacesOrgName?: string | undefined };
  purpose?: string;
  /** The caller claims it once: the token is for this one request. */
  jti: string;
  keyId: string;
}

export type DelegationError =
  | "not-configured"
  | "malformed"
  | "wrong-type"
  | "unknown-key"
  | "invalid"
  | "lifetime-too-long"
  | "unbound"
  | "request-mismatch";

/** The request a delegation token arrived on. */
interface ReceivedRequest {
  method: string;
  /** Path and query as received (`req.originalUrl`). */
  url: string;
  rawBody: Buffer;
}

/** The request a bound token names (and its jti, which the caller claims once). */
const Binding = z.object({ htm: z.string(), htu: z.string(), bh: z.string(), jti: z.string().min(1) });

/**
 * Whether `binding` names `req`. `htu` is the path Spaces called; a proxy in front of
 * claw-auth may strip a prefix, so the received path must be its tail, starting at a path segment.
 */
function boundTo({ htm, htu, bh }: z.infer<typeof Binding>, req: ReceivedRequest): boolean {
  if (htm !== req.method.toUpperCase()) return false;
  if (!req.url.startsWith("/") || !(htu === req.url || htu.endsWith(req.url))) return false;
  return bh === createHash("sha256").update(req.rawBody).digest("hex");
}

const keyCache = new Map<string, Promise<CryptoKey>>();

/** kid -> PEM (SPKI). Parsed once; rotation means adding a kid, then removing the old one. */
function publicKeyPem(kid: string): string | undefined {
  return Object.hasOwn(CONFIG.spacesDelegationPublicKeys, kid) ? CONFIG.spacesDelegationPublicKeys[kid] : undefined;
}

function publicKey(kid: string): Promise<CryptoKey> | undefined {
  const pem = publicKeyPem(kid);
  if (!pem) return undefined;
  let key = keyCache.get(kid);
  if (!key) {
    key = importSPKI(pem, "ES256");
    keyCache.set(kid, key);
  }
  return key;
}

/** A token from a request header (a repeated header counts as malformed). */
const RawToken = z.string().trim().min(1);
const Lifetime = z.object({ iat: z.number(), exp: z.number() });
/** A delegation's claims after the signature is checked. */
const DelegationClaims = Lifetime.extend({
  sub: z.string().trim().min(1),
  ws: z.string().trim().min(1).optional().catch(undefined),
  sorg: z.string().trim().min(1).optional().catch(undefined),
  wss: z.string().trim().min(1).optional().catch(undefined),
  sorgn: z.string().trim().min(1).optional().catch(undefined),
  prp: z.string().optional().catch(undefined),
  jti: z.string().optional().catch(undefined),
});
/** An event token's claims after the signature is checked. */
const EventClaims = Lifetime.extend({
  sub: z.string().trim().min(1),
  ws: z.string().min(1),
  app: z.string(),
  bh: z.string(),
  jti: z.string(),
  prp: z.string().optional().catch(undefined),
});

export async function verifySpacesDelegation(raw: unknown, req: ReceivedRequest): Promise<SpacesDelegation | DelegationError> {
  if (Object.keys(CONFIG.spacesDelegationPublicKeys).length === 0) return "not-configured";
  const token = RawToken.safeParse(raw).data;
  if (!token) return "malformed";

  let kid: string | undefined;
  let typ: string | undefined;
  try {
    ({ kid, typ } = decodeProtectedHeader(token));
  } catch {
    return "malformed";
  }
  // Only the per-request kind names a user here (event and session tokens don't).
  if (typ !== DELEGATION_TYP) return "wrong-type";
  const key = kid ? publicKey(kid) : undefined;
  if (!kid || !key) return "unknown-key";

  try {
    const { payload } = await jwtVerify(token, await key, {
      algorithms: ["ES256"],
      issuer: DELEGATION_ISSUER,
      audience: DELEGATION_AUDIENCE,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["sub", "iat", "exp"],
    });
    const claims = DelegationClaims.safeParse(payload).data;
    if (!claims) return "invalid";
    if (claims.exp - claims.iat > MAX_LIFETIME_SECONDS) return "lifetime-too-long";
    const binding = Binding.safeParse(payload);
    if (!binding.success) return "unbound";
    if (!boundTo(binding.data, req)) return "request-mismatch";
    return {
      spacesUserId: claims.sub,
      ...(claims.ws ? { workspaceId: claims.ws } : {}),
      ...(claims.ws && claims.sorg ? { workspace: { spacesOrgId: claims.sorg, status: claims.wss, ...(claims.sorgn ? { spacesOrgName: claims.sorgn } : {}) } } : {}),
      ...(claims.prp !== undefined ? { purpose: claims.prp } : {}),
      jti: binding.data.jti,
      keyId: kid,
    };
  } catch {
    return "invalid";
  }
}

// ── Event tokens (Spaces → claw-auth events for agent principals) ────────────

export const EVENT_HEADER = "x-spaces-event";
const EVENT_TYP = "claw-event+jwt";

/** Purpose of the event token on a flow-card click (Spaces claw/events.ts postAgentFlowAction). */
export const FLOW_ACTION_PURPOSE = "event:flow_action";

export interface SpacesEvent {
  /** The user who caused the event (sender), or the agent's own bot for system events. */
  spacesUserId: string;
  workspaceId: string;
  /** The Claw agent's Spaces app the event is for. */
  appId: string;
  purpose?: string;
  jti: string;
}

/** An event token's claims, once its signature (Spaces' key), typ, issuer, audience and lifetime hold. */
async function eventPayload(raw: unknown): Promise<JWTPayload | DelegationError> {
  if (Object.keys(CONFIG.spacesDelegationPublicKeys).length === 0) return "not-configured";
  const token = RawToken.safeParse(raw).data;
  if (!token) return "malformed";
  let header: { kid?: string; typ?: string };
  try {
    header = decodeProtectedHeader(token);
  } catch {
    return "malformed";
  }
  if (header.typ !== EVENT_TYP) return "invalid";
  const key = header.kid ? publicKey(header.kid) : undefined;
  if (!header.kid || !key) return "unknown-key";
  try {
    const { payload } = await jwtVerify(token, await key, {
      algorithms: ["ES256"],
      issuer: DELEGATION_ISSUER,
      audience: DELEGATION_AUDIENCE,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ["sub", "iat", "exp", "jti"],
    });
    const lifetime = Lifetime.safeParse(payload).data;
    if (!lifetime) return "invalid";
    return lifetime.exp - lifetime.iat > MAX_LIFETIME_SECONDS ? "lifetime-too-long" : payload;
  } catch {
    return "invalid";
  }
}

/**
 * The claims of a token of type `typ` that Spaces signed for claw-auth; undefined for any other. One
 * that has run out counts too, so this says who to count a request by, never who may do something.
 */
export async function signedBySpaces(raw: unknown, typ: string): Promise<JWTPayload | undefined> {
  const token = RawToken.safeParse(raw).data;
  if (!token) return undefined;
  try {
    const header = decodeProtectedHeader(token);
    const key = header.typ === typ && header.kid ? publicKey(header.kid) : undefined;
    if (!key) return undefined;
    const { payload } = await compactVerify(token, await key, { algorithms: ["ES256"] });
    const claims = JSON.parse(Buffer.from(payload).toString("utf8")) as JWTPayload | null;
    return claims?.iss === DELEGATION_ISSUER && claims.aud === DELEGATION_AUDIENCE ? claims : undefined;
  } catch {
    return undefined;
  }
}

/** Whether Spaces signed this event token; its app, body and single use are for the route to check. */
export async function isSpacesEvent(raw: unknown): Promise<boolean> {
  return typeof (await eventPayload(raw)) !== "string";
}

/**
 * Verify an event token for the agent app `appId` over the exact request body: eventPayload, its
 * app, and that `bh` is the SHA-256 of `rawBody`. Replay is checked by the caller (jti).
 */
export async function verifySpacesEvent(
  raw: unknown,
  appId: string,
  rawBody: Buffer,
): Promise<SpacesEvent | DelegationError | "wrong-app" | "body-mismatch"> {
  const payload = await eventPayload(raw);
  if (typeof payload === "string") return payload;
  if (payload["app"] !== appId) return "wrong-app";
  if (payload["bh"] !== createHash("sha256").update(rawBody).digest("hex")) return "body-mismatch";
  const claims = EventClaims.safeParse(payload).data;
  if (!claims) return "invalid";
  return {
    spacesUserId: claims.sub,
    workspaceId: claims.ws,
    appId,
    ...(claims.prp !== undefined ? { purpose: claims.prp } : {}),
    jti: claims.jti,
  };
}
