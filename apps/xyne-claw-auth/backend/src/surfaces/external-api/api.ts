/**
 * The one door to outbound integrator HTTP. Every call this surface makes to a
 * caller-supplied URL goes through postExternalCallback(), which owns headers,
 * body signing, timeout, redirect policy, and status classification.
 * `fetch` must not appear anywhere else in surfaces/external-api/.
 *
 * Deliberate deviation from surfaces/slack/api.ts: this RETURNS an outcome
 * instead of throwing. A thrown fetch error can carry the request headers, which
 * include the callback's signature, so the underlying error is never propagated,
 * wrapped, or logged. Callers get a CallbackOutcome instead.
 */
import { createHmac } from "node:crypto";
import {
  CALLBACK_TIMEOUT_MS,
  RETRYABLE_STATUSES,
  RETRYABLE_STATUS_MIN,
} from "./const.js";
import { safeFetch } from "../../lib/safe-fetch.js";

/**
 * Result of a single callback attempt.
 * `networkFailure` carries no detail by design — see the note above.
 */
export type CallbackOutcome =
  | { kind: "delivered"; httpStatus: number }
  | { kind: "rejected"; httpStatus: number; retryable: boolean }
  | { kind: "networkFailure" };

/** Transient server-side or throttling failures are worth another attempt. */
function isRetryableStatus(status: number): boolean {
  return status >= RETRYABLE_STATUS_MIN || RETRYABLE_STATUSES.has(status);
}

/**
 * What an integrator checks a callback with: `x-claw-timestamp` (Unix seconds) and `x-claw-signature`,
 * `sha256=<hex>` of the HMAC with their secret over `<timestamp>.<raw body>`. They refuse a timestamp
 * more than a few minutes old. The secret itself is never sent.
 */
export function callbackSignature(body: string, secret: string, now = Date.now()): Record<string, string> {
  const timestamp = String(Math.floor(now / 1000));
  return {
    "x-claw-timestamp": timestamp,
    "x-claw-signature": `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`,
  };
}

export async function postExternalCallback(input: {
  url: string;
  /** Pre-serialized JSON. Signed verbatim so the integrator verifies the bytes
   *  we actually sent, not a re-serialization of them. */
  body: string;
  /** Caller-provided callback secret. Never the internal claw/auth S2S key. */
  secret?: string;
  timeoutMs?: number;
}): Promise<CallbackOutcome> {
  try {
    // safeFetch: an integrator's URL, public only (as the delivery gate checked; loopback in
    // dev, as that gate allows). maxRedirects: 0 keeps the never-follow policy below.
    const response = await safeFetch(input.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(input.secret !== undefined ? callbackSignature(input.body, input.secret) : {}),
      },
      body: input.body,
      // Never follow redirects: a redirect could bounce an allow-listed host to
      // an internal one, defeating the SSRF gate applied before this call.
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs ?? CALLBACK_TIMEOUT_MS),
    }, { maxRedirects: 0, allowLoopbackInDev: true });

    if (response.ok) return { kind: "delivered", httpStatus: response.status };
    return {
      kind: "rejected",
      httpStatus: response.status,
      retryable: isRetryableStatus(response.status),
    };
  } catch {
    // Invariant: swallow the error object entirely. Some fetch implementations
    // attach request headers to it, which hold the callback's signature.
    return { kind: "networkFailure" };
  }
}
