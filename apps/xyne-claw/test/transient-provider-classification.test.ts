import { test, expect } from "vitest";
import {
  isTransientProviderError,
  ProviderStallError,
  ProviderTerminalError,
  ProviderRefusalError,
  isRefusalTurnError,
} from "../src/agent.js";

// The exact OpenAI/Codex 5xx body that dead-ended euler-doctor on 2026-08-18:
// the SDK exhausted its own auto-retries and surfaced this instead of throwing,
// so the run must treat it as a fallback-eligible transient error.
const CODEX_SERVER_ERROR =
  'Codex error: {"type":"error","error":{"type":"server_error","code":"server_error","message":"An error occurred while processing your request. You can retry your request, or contact us through our help center at help.openai.com if the error persists. Please include the request ID abc in your message.","param":null},"sequence_number":2}';

test("ProviderTerminalError is transient (falls back)", () => {
  expect(isTransientProviderError(new ProviderTerminalError("codex", "server_error"))).toBe(true);
});

test("a model call the provider refused for good is not transient (no capacity retry)", () => {
  // What the data plane hands back (data-plane.ts providerShapedError), after the SDK's retries.
  for (const status of [400, 401, 402, 403, 404, 413, 422]) {
    expect(isTransientProviderError(new ProviderTerminalError("spaces", `${status} provider error ${status} (error)`)), String(status)).toBe(false);
  }
  expect(isTransientProviderError(new ProviderTerminalError("spaces", "422 data plane: ref-unavailable"))).toBe(false);
  // Rate limits and 5xx still wait and retry.
  expect(isTransientProviderError(new ProviderTerminalError("spaces", "429 provider error 429 (rate_limit)"))).toBe(true);
  expect(isTransientProviderError(new ProviderTerminalError("spaces", "502 provider error 502 (error)"))).toBe(true);
});

test("ProviderStallError stays transient", () => {
  expect(isTransientProviderError(new ProviderStallError("spaces", 120000))).toBe(true);
});

test("Codex server_error 5xx body is transient", () => {
  expect(isTransientProviderError(new Error(CODEX_SERVER_ERROR))).toBe(true);
});

test("bare server_error / 500 / internal server error are transient", () => {
  expect(isTransientProviderError(new Error("server_error"))).toBe(true);
  expect(isTransientProviderError(new Error("upstream returned 500"))).toBe(true);
  expect(isTransientProviderError(new Error("Internal Server Error"))).toBe(true);
});

test("existing 5xx gateway signals remain transient", () => {
  expect(isTransientProviderError(new Error("502 Bad Gateway"))).toBe(true);
  expect(isTransientProviderError(new Error("503 service unavailable"))).toBe(true);
  expect(isTransientProviderError(new Error("504 gateway timeout"))).toBe(true);
  expect(isTransientProviderError(new Error("model overloaded"))).toBe(true);
});

test("non-transient errors are NOT misclassified", () => {
  // A 4xx / validation / logic error must hard-fail, not walk the fallback chain.
  expect(isTransientProviderError(new Error("400 bad request"))).toBe(false);
  expect(isTransientProviderError(new Error("invalid_api_key"))).toBe(false);
  expect(isTransientProviderError(new Error("tool arguments failed schema validation"))).toBe(false);
  expect(isTransientProviderError(undefined)).toBe(false);
  expect(isTransientProviderError(null)).toBe(false);
});

test("ProviderRefusalError is not transient (no fallback, no capacity retry)", () => {
  expect(isTransientProviderError(new ProviderRefusalError("claude"))).toBe(false);
});

test("Claude's refusal turn error is recognised only for the claude provider", () => {
  expect(isRefusalTurnError("claude", "An unknown error occurred")).toBe(true);
  expect(isRefusalTurnError("codex", "An unknown error occurred")).toBe(false);
  expect(isRefusalTurnError("claude", "529 overloaded_error")).toBe(false);
});
