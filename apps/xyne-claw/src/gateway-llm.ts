/**
 * Model-gateway calls through @xyne/litellm-client (its retries and timeouts), held to the
 * same rule as gatewayFetch: the URL must be on LITELLM_URL's origin. The package never
 * follows a redirect, so no hop can leave that origin. The only file that may import the
 * package (eslint.config.mjs).
 */
import { fetchLiteLLMWithRetry, liteLLMUrlProblem, type LiteLLMFetchOptions } from "@xyne/litellm-client";
import { LITELLM } from "./config.js";
import { isGatewayOrigin, SafeFetchError } from "./safe-fetch.js";

export type { LiteLLMFetchOptions };

/** Why LITELLM_URL can't be the gateway (not https, not a URL), or undefined; main.ts refuses to boot on one. */
export function gatewayUrlProblem(): string | undefined {
  return liteLLMUrlProblem(LITELLM.url);
}

export function fetchGatewayLLM(url: string, init: Omit<RequestInit, "signal">, options: LiteLLMFetchOptions): Promise<Response> {
  if (!isGatewayOrigin(url)) {
    return Promise.reject(new SafeFetchError("Target is not the model gateway (LITELLM_URL)", "not-config-origin", url));
  }
  return fetchLiteLLMWithRetry(url, init, options);
}
