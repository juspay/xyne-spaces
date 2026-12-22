import { createHmac, timingSafeEqual } from "node:crypto";
import { CONFIG } from "../config.js";

const TOKEN_VERSION = 1;

export interface SessionTokenPayload {
  v: number;
  sid: string;
  uid: string;
  aslug?: string;
  appid?: string;
  iat: number;
  exp: number;
  /** When the run's first token was issued; a refreshed token keeps it (refreshRunToken). */
  oiat?: number;
  /** The Spaces workspace the run started in (start-run.ts): its workspace-scoped access is this
   *  one's, never the person's current one. A run without it gets none. */
  ws?: string;
  /** An agent this run called: a write it queues is approved as that agent, not the caller. */
  callee?: true;
  /** The conversation the run's session is kept under (a branch's or an /eval arm's own, else the
   *  run's): the only session it may lock (acl/policies/runtime.ts ownSession). */
  conv?: string;
}

function b64url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

function fromB64url(input: string): Buffer {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  return Buffer.from(input.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function sign(payloadB64: string): string {
  const sig = createHmac("sha256", CONFIG.sessionSigningKey).update(payloadB64).digest();
  return b64url(sig);
}

function signLegacy(payloadB64: string): string {
  const sig = createHmac("sha256", CONFIG.legacySessionSigningKey).update(payloadB64).digest();
  return b64url(sig);
}

function encodeToken(payload: SessionTokenPayload): string {
  const payloadB64 = b64url(JSON.stringify(payload));
  return `${payloadB64}.${sign(payloadB64)}`;
}

export function mintSessionToken(
  args: { sessionId: string; userId: string; agentSlug?: string; spacesAppId?: string; workspaceId?: string; sessionConversationId?: string | undefined; callee?: boolean; ttlSeconds: number },
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionTokenPayload = {
    v: TOKEN_VERSION,
    sid: args.sessionId,
    uid: args.userId,
    ...(args.agentSlug ? { aslug: args.agentSlug } : {}),
    ...(args.spacesAppId ? { appid: args.spacesAppId } : {}),
    ...(args.workspaceId ? { ws: args.workspaceId } : {}),
    ...(args.callee ? { callee: true as const } : {}),
    ...(args.sessionConversationId ? { conv: args.sessionConversationId } : {}),
    iat: now,
    exp: now + Math.max(60, Math.floor(args.ttlSeconds)),
  };
  return encodeToken(payload);
}

/** A run's token as start-run.ts mints it; a shorter-lived one (a callback's own) is not refreshed. */
const RUN_TOKEN_SECONDS = 6 * 3600;
/** A run's token is refreshed for at most this long after its first was issued. */
const REFRESH_LIMIT_SECONDS = 30 * 3600;

/**
 * A run's token, re-issued for 6 h from now with the same claims, for a run that waited in the
 * runtime's queue: its token's clock starts when it is queued, the run's own deadline only when
 * it starts. A reason instead when `raw` is not run `sessionId`'s token (past the result grace),
 * not a run's, or the run's first token was issued more than 30 h ago.
 */
export function refreshRunToken(raw: string | undefined, sessionId: string): { token: string } | { refused: string } {
  const run = verifySessionToken(raw, RESULT_GRACE_SECONDS);
  if (typeof run === "string") return { refused: run };
  if (run.sid !== sessionId) return { refused: "sid-mismatch" };
  if (!run.oiat && run.exp - run.iat < RUN_TOKEN_SECONDS) return { refused: "not-a-run-token" };
  const now = Math.floor(Date.now() / 1000);
  const oiat = run.oiat ?? run.iat;
  const exp = Math.min(now + RUN_TOKEN_SECONDS, oiat + REFRESH_LIMIT_SECONDS);
  if (exp <= now) return { refused: "too-old" };
  return { token: encodeToken({ ...run, iat: now, exp, oiat }) };
}

export type VerifyError = "malformed" | "bad-signature" | "bad-version" | "expired" | "bad-payload";

/**
 * Check a result-callback's `x-session-token` against the sessionId the callback
 * claims to be for. The pod attaches the run's sessionToken on every result
 * callback; the token's `sid` MUST equal the run's sessionId. This is what makes
 * a result spoof-resistant per-run rather than relying on the shared S2S key
 * alone. The /result endpoints reject (401) when this fails.
 */
export function checkResultCallbackToken(
  rawToken: string | undefined,
  expectedSessionId: string,
): { ok: true; run: SessionTokenPayload } | { ok: false; reason: string } {
  const r = verifySessionToken(rawToken, RESULT_GRACE_SECONDS);
  if (typeof r === "string") return { ok: false, reason: r };
  if (!expectedSessionId || r.sid !== expectedSessionId) return { ok: false, reason: "sid-mismatch" };
  return { ok: true, run: r };
}

/**
 * A result may come this long after its run's token expired (a queued or long run): the token
 * still names that run only, so it can post nothing else.
 */
export const RESULT_GRACE_SECONDS = 24 * 3600;

/**
 * Who an LLM call claw-auth asked the runtime for outside a run is billed to (lib/http.ts
 * usageHeaders): the runtime echoes it on the call's usage event, and claw-auth takes the
 * event's user, org, agent and conversation from it alone (lib/llm-usage.ts). Not a session
 * token: its own key and shape, so it proves nothing else.
 */
export interface UsageScopeClaims {
  run?: string;
  uid?: string;
  org?: string;
  aslug?: string;
  conv?: string;
  exp: number;
}

const usageKey = (root: Buffer) => createHmac("sha256", root).update("claw:usage-scope").digest();
const signUsage = (payloadB64: string, root = CONFIG.sessionSigningKey) => b64url(createHmac("sha256", usageKey(root)).update(payloadB64).digest());

export function mintUsageScope(scope: { runId?: string | undefined; userId?: string | undefined; orgId?: string | undefined; agentSlug?: string | undefined; conversationId?: string | undefined }): string {
  const claims: UsageScopeClaims = {
    ...(scope.runId ? { run: scope.runId } : {}),
    ...(scope.userId ? { uid: scope.userId } : {}),
    ...(scope.orgId ? { org: scope.orgId } : {}),
    ...(scope.agentSlug ? { aslug: scope.agentSlug } : {}),
    ...(scope.conversationId ? { conv: scope.conversationId } : {}),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const payloadB64 = b64url(JSON.stringify(claims));
  return `us1.${payloadB64}.${signUsage(payloadB64)}`;
}

/** A usage scope claw-auth minted, taken as long as a run's result is (the runtime batches and retries). */
export function verifyUsageScope(raw: string | undefined): UsageScopeClaims | null {
  const [tag, payloadB64 = "", sig = ""] = (raw ?? "").split(".");
  if (tag !== "us1") return null;
  // The current key, or the legacy one a scope minted before a rotation used (as verifySessionToken).
  const given = fromB64url(sig);
  const matches = (root: Buffer) => {
    const want = fromB64url(signUsage(payloadB64, root));
    return want.length === given.length && timingSafeEqual(want, given);
  };
  if (!matches(CONFIG.sessionSigningKey) && !matches(CONFIG.legacySessionSigningKey)) return null;
  try {
    const claims = JSON.parse(fromB64url(payloadB64).toString("utf8")) as UsageScopeClaims;
    return typeof claims.exp === "number" && claims.exp + RESULT_GRACE_SECONDS > Math.floor(Date.now() / 1000) ? claims : null;
  } catch {
    return null;
  }
}

export function verifySessionToken(raw: string | undefined, graceSeconds = 0): SessionTokenPayload | VerifyError {
  if (!raw || typeof raw !== "string") return "malformed";
  const dot = raw.indexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return "malformed";
  const payloadB64 = raw.slice(0, dot);
  const sigB64 = raw.slice(dot + 1);

  const givenBuf = fromB64url(sigB64);
  const expectedBuf = fromB64url(sign(payloadB64));
  const legacyExpectedBuf = fromB64url(signLegacy(payloadB64));
  const matchesCurrent = expectedBuf.length === givenBuf.length && timingSafeEqual(expectedBuf, givenBuf);
  const matchesLegacy = legacyExpectedBuf.length === givenBuf.length && timingSafeEqual(legacyExpectedBuf, givenBuf);
  if (!matchesCurrent && !matchesLegacy) return "bad-signature";

  let payload: SessionTokenPayload;
  try {
    payload = JSON.parse(fromB64url(payloadB64).toString("utf8")) as SessionTokenPayload;
  } catch {
    return "bad-payload";
  }
  if (payload.v !== TOKEN_VERSION) return "bad-version";
  if (typeof payload.sid !== "string" || !payload.sid) return "bad-payload";
  if (typeof payload.uid !== "string" || !payload.uid) return "bad-payload";
  if (typeof payload.exp !== "number" || payload.exp + graceSeconds <= Math.floor(Date.now() / 1000)) return "expired";

  return payload;
}
