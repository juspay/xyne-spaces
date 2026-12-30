import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";

// LiteLLM completions are non-streaming here: the gateway can send response
// headers only after generating the full completion. Disable undici's default
// headers/body timeouts so the caller's per-attempt timeout is the sole clock.
// A genuinely unreachable gateway still fails quickly during connection setup.
// Honors HTTPS_PROXY/NO_PROXY: an explicit dispatcher bypasses NODE_USE_ENV_PROXY,
// and stacks whose egress goes through a proxy cannot reach the gateway directly.
const llmDispatcher = new EnvHttpProxyAgent({
  headersTimeout: 0,
  bodyTimeout: 0,
  connectTimeout: 10_000,
});

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
type UndiciResponse = Awaited<ReturnType<typeof undiciFetch>>;

export interface LiteLLMRetryEvent {
  label: string;
  attempt: number;
  maxRetries: number;
  delayMs: number;
  status?: number;
  error?: unknown;
}

export interface LiteLLMFetchOptions {
  /** Timeout applied independently to every request attempt. */
  timeoutMs: number;
  /** Operation name included in retry diagnostics. */
  label: string;
  /** Retries after the initial request. Defaults to 3; use 0 for single-shot. */
  maxRetries?: number;
  /** Optional structured retry hook. Defaults to a concise console warning. */
  onRetry?: (event: LiteLLMRetryEvent) => void;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The gateway URL is wrong: a setting to fix, not a failure to retry. */
export class LiteLLMConfigError extends TypeError {
  override name = "LiteLLMConfigError";
}

/**
 * Why `url` may not be used as the gateway, or undefined if it may. The gateway is reached
 * over https; plain http only on loopback (a local gateway in development), or anywhere
 * when LITELLM_ALLOW_INSECURE_HTTP=true (a gateway on a private network, such as an
 * in-cluster Service). The request carries the caller's key and the whole prompt.
 * Services call this at boot, so a bad setting stops them there.
 */
export function liteLLMUrlProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Not echoed: a malformed URL can still carry credentials.
    return "LiteLLM URL is not a valid URL";
  }
  if (parsed.protocol === "https:") return undefined;
  if (parsed.protocol === "http:") {
    if (LOOPBACK_HOSTS.has(parsed.hostname) || process.env["LITELLM_ALLOW_INSECURE_HTTP"] === "true") return undefined;
  }
  return `LiteLLM URL must be https (plain http only on localhost, or with LITELLM_ALLOW_INSECURE_HTTP=true): ${parsed.origin}`;
}

function assertGatewayUrl(url: string): void {
  const problem = liteLLMUrlProblem(url);
  if (problem) throw new LiteLLMConfigError(problem);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt: number, response: UndiciResponse | undefined): number {
  // Honor Retry-After when LiteLLM sends one (seconds); otherwise use
  // 5s/15s/45s exponential backoff with ±20% jitter.
  const retryAfter = Number(response?.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1_000, 60_000);
  }

  const base = 5_000 * Math.pow(3, attempt);
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.min(base * jitter, 60_000);
}

function logRetry(event: LiteLLMRetryEvent): void {
  const reason =
    event.status !== undefined
      ? `status=${event.status}`
      : `error=${event.error instanceof Error ? event.error.message : String(event.error)}`;
  console.warn(
    `[litellm-retry] ${event.label}: ${reason} — retry ${event.attempt}/${event.maxRetries} in ${Math.round(event.delayMs / 1_000)}s`,
  );
}

/**
 * Fetch a LiteLLM endpoint with a caller-controlled per-attempt timeout.
 *
 * Retries 429/500/502/503/504 responses and network-level failures. Returns
 * the final HTTP response even when it is non-OK; throws only when every
 * attempt failed before receiving a response.
 */
export async function fetchLiteLLMWithRetry(
  url: string,
  init: Omit<RequestInit, "signal">,
  options: LiteLLMFetchOptions,
): Promise<Response> {
  const maxRetries = options.maxRetries ?? 3;
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError("maxRetries must be a non-negative integer");
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be a positive finite number");
  }
  assertGatewayUrl(url);

  let lastError: unknown;
  let lastResponse: UndiciResponse | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const delayMs = backoffMs(attempt - 1, lastResponse);
      const event: LiteLLMRetryEvent = {
        label: options.label,
        attempt,
        maxRetries,
        delayMs,
        ...(lastResponse ? { status: lastResponse.status } : { error: lastError }),
      };
      (options.onRetry ?? logRetry)(event);
      await sleep(delayMs);
    }

    try {
      // A redirect is never followed: a 307/308 would send the key-bearing request and the
      // whole prompt again to whatever host the reply names. The 3xx is returned as the final,
      // non-OK response (no retry). After ...init, so no caller turns following back on.
      const response = await undiciFetch(url, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
        dispatcher: llmDispatcher,
      } as Parameters<typeof undiciFetch>[1]);

      if (!RETRYABLE_STATUSES.has(response.status) || attempt === maxRetries) {
        return response as unknown as Response;
      }

      // The caller never sees intermediate retry responses. Release their
      // bodies so the dispatcher can reuse the connection during backoff.
      await response.body?.cancel().catch(() => undefined);
      lastResponse = response;
      lastError = undefined;
    } catch (error) {
      lastError = error;
      lastResponse = undefined;
    }
  }

  // HTTP responses return from inside the loop; reaching here means every
  // attempt failed before a response was received.
  throw lastError;
}

/** Semantic alias for callers that select retry behavior through maxRetries. */
export const fetchLiteLLM = fetchLiteLLMWithRetry;
