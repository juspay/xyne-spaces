import { AsyncLocalStorage } from "node:async_hooks";
import { serviceAuthHeaders } from "./service-assertion.js";
import { createLogger } from "./logger.js";
import { SERVER } from "./config.js";
import { internalFetch } from "./safe-fetch.js";

const log = createLogger("run-credentials");
let warnedNoKey = false;

/**
 * The current run's session token (issued by claw-auth for this run), so calls
 * to claw-auth made anywhere inside the run can prove which run and user they
 * are for without threading the token through every signature. claw-auth takes
 * the user only from this token; x-user-id is ignored.
 */
const store = new AsyncLocalStorage<{ sessionToken: string }>();

/** Pin the run's session token for the rest of this async flow. */
export function pinRunSessionToken(sessionToken: string): void {
  if (sessionToken) store.enterWith({ sessionToken });
}

/** Run `fn` with `sessionToken` as the current run's token. */
export function withRunSessionToken<T>(sessionToken: string, fn: () => T): T {
  return store.run({ sessionToken }, fn);
}

export function currentRunSessionToken(): string | undefined {
  return store.getStore()?.sessionToken;
}

/**
 * Best-effort decode of the claw-auth session token payload (`payloadB64.sig`).
 * We do NOT hold the signing key, so this is a consistency check only — the
 * cryptographic verification happens on claw-auth for every call that presents
 * the token (MCP, OAuth token retrieval). Rejecting uid/sid mismatches here
 * gives callers a fast 400 instead of a half-run that fails on the first
 * authenticated outbound call. runTokenFor reads its expiry the same way, only
 * to decide when to ask claw-auth for a fresh token, which claw-auth verifies.
 */
export function decodeSessionTokenPayload(
  raw: string,
): { sid?: string; uid?: string; aslug?: string; exp?: number } | null {
  const dot = raw.indexOf(".");
  if (dot <= 0) return null;
  const payloadB64 = raw.slice(0, dot).replace(/-/g, "+").replace(/_/g, "/");
  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64").toString("utf8"),
    ) as Record<string, unknown>;
    return {
      ...(typeof parsed["sid"] === "string" ? { sid: parsed["sid"] } : {}),
      ...(typeof parsed["uid"] === "string" ? { uid: parsed["uid"] } : {}),
      ...(typeof parsed["aslug"] === "string"
        ? { aslug: parsed["aslug"] }
        : {}),
      ...(typeof parsed["exp"] === "number" ? { exp: parsed["exp"] } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * The token a queued run (or one of its callees) starts with: its own when it has `needSeconds`
 * left, else a fresh one from claw-auth (the token's clock starts when the run is queued, the
 * run's deadline only when it starts). Its own when claw-auth can't give one: no worse than before.
 */
export async function runTokenFor(sessionToken: string, needSeconds: number): Promise<string> {
  const claims = decodeSessionTokenPayload(sessionToken);
  if (!claims?.sid || (claims.exp ?? 0) - Date.now() / 1000 >= needSeconds) return sessionToken;
  const url = `${SERVER.authServiceUrl.replace(/\/$/, "")}/claw/api/v1/sessions/${encodeURIComponent(claims.sid)}/run-token`;
  try {
    const res = await internalFetch(url, { method: "POST", headers: clawAuthHeaders("POST", url, sessionToken), signal: AbortSignal.timeout(10_000) });
    const body = (await res.json().catch(() => ({}))) as { token?: unknown };
    if (res.ok && typeof body.token === "string") return body.token;
    log.warn(`[run-credentials] no fresh token for session=${claims.sid}: HTTP ${res.status}`);
  } catch (err) {
    log.warn(`[run-credentials] no fresh token for session=${claims.sid}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return sessionToken;
}

/**
 * Headers for a call from the runtime to claw-auth: a one-shot service
 * assertion, plus the run's session token when there is one (passed, or the current run's).
 */
export function clawAuthHeaders(method: string, url: string, sessionToken?: string): Record<string, string> {
  const token = sessionToken ?? currentRunSessionToken();
  try {
    return serviceAuthHeaders(method, url, token ? { sessionToken: token } : {});
  } catch (err) {
    // No signing key: send nothing, so claw-auth refuses the call (fail closed)
    // instead of a fire-and-forget caller crashing the run. Boot refuses to
    // start without the key, so this only happens if it is removed at runtime.
    if (!warnedNoKey) {
      warnedNoKey = true;
      log.error(`[run-credentials] cannot sign calls to claw-auth: ${err instanceof Error ? err.message : String(err)}`);
    }
    return {};
  }
}
