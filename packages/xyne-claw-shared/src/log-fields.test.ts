import { expect, it } from "vitest";
import { errorCode, gatewayErrorCode, mimeForLog, parseSafeMessage } from "./log-fields.js";

it("a gateway's error body is its code or type, else its length", () => {
  expect(gatewayErrorCode(JSON.stringify({ error: { code: "context_length_exceeded", type: "x", message: "zebra" } }))).toBe("context_length_exceeded");
  expect(gatewayErrorCode(JSON.stringify({ error: { code: null, type: "overloaded_error", message: "zebra" } }))).toBe("overloaded_error");
  expect(gatewayErrorCode(JSON.stringify({ error: { code: 429 } }))).toBe("429");
  const worded = JSON.stringify({ error: { code: "no zebra here", message: "zebra" } });
  expect(gatewayErrorCode(worded)).toBe(`${worded.length} chars`);
  expect(gatewayErrorCode("zebra")).toBe("5 chars");
  expect(gatewayErrorCode("null")).toBe("4 chars");
  expect(gatewayErrorCode("")).toBe("0 chars");
});

it("a gateway's code is a word rather than a number, also from a body cut short", () => {
  expect(gatewayErrorCode(JSON.stringify({ error: { code: "429", type: "rate_limit_error" } }))).toBe("rate_limit_error");
  expect(gatewayErrorCode(JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED" } }))).toBe("PERMISSION_DENIED");
  expect(gatewayErrorCode(JSON.stringify({ error: { code: "400", type: "None" } }))).toBe("400");
  expect(gatewayErrorCode('{"type":"error","error":{"type":"overloaded_error","message":"zebra')).toBe("overloaded_error");
  expect(gatewayErrorCode('{"error":{"message":"a \\" {","type":"overloaded_error","mess')).toBe("overloaded_error");
  const request = '{"request":{"error":{"code":"zebra"}},"mess';
  expect(gatewayErrorCode(request)).toBe(`${request.length} chars`);
  expect(gatewayErrorCode(JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", errors: [{ reason: "rateLimitExceeded" }] } }))).toBe("rateLimitExceeded");
  expect(gatewayErrorCode('{"request":{"type":"zebra"},"mess')).toBe("33 chars");
  for (const cut of ['{"error":{"message":"a"},"request":{"type":"zebra"},"more":', '{"error":{"message":"}","param":{"type":"zebra"},"more":', '{"error":{"message":"a","list":[{"code":"zebra"}],"more":']) {
    expect(gatewayErrorCode(cut)).toBe(`${cut.length} chars`);
  }
  expect(gatewayErrorCode('{"error":{"param":{"type":"zebra"},"type":"overloaded_error","mess')).toBe("overloaded_error");
  expect(gatewayErrorCode(JSON.stringify({ error: { message: "litellm.ContextWindowExceededError: zebra", type: null, code: "400" } }))).toBe("ContextWindowExceededError");
  expect(gatewayErrorCode('{"error":{"code":"429","message":"a \\"type\\": \\"zebra\\" b')).toMatch(/^\d+ chars$/);
});

const body = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "zebra" } });

it.each([
  [`400 ${body}`, "400 invalid_request_error"],
  [new Error(`Provider x returned a terminal error after exhausting auto-retries: 400 ${body}`), "Error 400 invalid_request_error"],
  [new Error("LiteLLM error: 503 zebra"), "Error 503"],
  [Object.assign(new Error("zebra"), { status: 403 }), "Error 403"],
  [Object.assign(new Error("zebra"), { name: "S3Error", $metadata: { httpStatusCode: 404 } }), "S3Error 404"],
  [new TypeError("fetch failed", { cause: Object.assign(new Error("connect 10.0.0.1"), { code: "ECONNREFUSED" }) }), "TypeError ECONNREFUSED"],
  [Object.assign(new Error("ENOENT: '/zebra.md'"), { code: "ENOENT" }), "Error ENOENT"],
  [Object.assign(new Error("429 zebra"), { type: "rate_limit_error" }), "Error 429 rate_limit_error"],
  ["429 provider error 429 (zebra_code)", "429 zebra_code"],
  ["422 data plane: ref-unavailable", "422 ref-unavailable"],
  ["OpenAI API error (422): 422 data plane: ref-unavailable", "422 ref-unavailable"],
  ["OpenAI API error (503): 503 zebra", "503"],
  ["Error Code zebra_code: zebra", "zebra_code"],
  ["You have hit your ChatGPT usage limit (plus plan).", "usage limit"],
  [new Error('Hindsight recall 404: {"detail":"zebra"}'), "Error 404"],
  ["No API key for provider: zebra", "No API key for provider"],
  ["incomplete: max_output_tokens", "max_output_tokens"],
  [Object.assign(new Error("zebra"), { statusCode: 409 }), "Error 409"],
  [Object.assign(new Error("zebra"), { code: 404 }), "Error 404"],
  ["Image generation failed: 500 — zebra", "500"],
  ["data plane: ref-unavailable", "ref-unavailable"],
  [new Error("data plane /v1/tool: 403 not-granted"), "Error 403 not-granted"],
  [`400 ${JSON.stringify({ error: { type: "provider-error", message: "prompt is too long: the request exceeds the model's maximum context length" } })}`, "400 context_length_exceeded"],
  ["content_blocked: zebra", "content_blocked"],
  ["zebra: a zebra", "14 chars"],
  ["Provider finish_reason: content_filter", "content_filter"],
  ["litellm.APIConnectionError: zebra", "APIConnectionError"],
  ["litellm.MidStreamFallbackError: litellm.APIError: zebra", "MidStreamFallbackError"],
  ["400 litellm.Timeout: zebra", "400 Timeout"],
  [new Error("Google API 503: <html>zebra"), "Error 503"],
  [new Error("Microsoft Graph API 429: zebra"), "Error 429"],
  [new Error("Drive upload 500: zebra"), "Error 500"],
  ["WebSocket closed 1009 zebra", "WebSocket closed 1009"],
  ["Provider zebra stalled: no stream activity for 180000ms", "no stream activity"],
  [Object.assign(new Error("Entity LLM slot busy for 120s (8/8 in use, 3 queued)"), { status: 503 }), "Error 503 slot busy"],
  ["400 data plane: bad request body", "400 bad request body"],
  ["Connection error.", "Connection error"],
  [new Error("Request timed out."), "Error Request timed out"],
  ["Stream ended without finish_reason", "Stream ended without finish_reason"],
  ["zebra: Quota Exceeded", "quota exceeded"],
  ["You exceeded your zebra", "exceeded your"],
  ["The zebra token is expired", "token is expired"],
  ["Auto-compaction failed: Summarization failed: 422 data plane: ref-unavailable", "422 ref-unavailable"],
  ["Compaction failed: Provider finish_reason: content_filter", "content_filter"],
  ["HTTP 503", "503"],
  ['429 {"error":{"code":429}}', "429"],
])("%s is its name, status and code", (err, expected) => {
  expect(errorCode(err)).toBe(expected);
});

it.each(["connect to host:443", "bad JSON at position 503", "500 ms", "failed after 500 ms", "error 500 ms in", "processed 400 records", "failed 500 files", "error 500 records", "a zebra finish_reason: zebra"])("no status is read from %s", (message) => {
  expect(errorCode(message)).toBe(`${message.length} chars`);
});

it("a content type is printed without its parameters", () => {
  expect(mimeForLog('application/pdf; name="zebra.pdf"')).toBe("application/pdf");
  expect(mimeForLog("image/svg+xml")).toBe("image/svg+xml");
  for (const type of ["zebra.pdf:application/pdf", "zebra", undefined]) expect(mimeForLog(type)).toBe("unknown type");
});

it("an unknown error is its length and where it was thrown", () => {
  function thrower() {
    return new Error("a zebra\n    at zebra (/zebra.ts:1:1)");
  }
  expect(errorCode(thrower())).toMatch(/^Error 36 chars at thrower log-fields\.test\.ts:\d+$/);
  expect(errorCode("zebra")).toBe("5 chars");
});

it("a message that isn't a string is read as one", () => {
  expect(errorCode(Object.assign(new Error(), { message: { a: 1 } }))).toMatch(/^Error 15 chars/);
  expect(errorCode({ status: 502 })).toBe("502");
  for (const value of [undefined, null, 5, Symbol("x"), Object.create(null)]) expect(errorCode(value)).toMatch(/^\d+ chars$/);
});

it("a JSON parse error is its name, any other error its message", () => {
  const parse = (text: string) => {
    try {
      return JSON.parse(text) as unknown;
    } catch (err) {
      return parseSafeMessage(err);
    }
  };
  expect(parse("zebra")).toBe("SyntaxError");
  expect(parseSafeMessage(new Error("timed out"))).toBe("timed out");
  expect(parseSafeMessage("stopped")).toBe("stopped");
  expect(parseSafeMessage(new Error(`unreadable reply: Unexpected token 'z', "zebra" is not valid JSON`))).toBe("unreadable reply: SyntaxError");
  expect(parseSafeMessage(Object.create(null))).toBe("");
});

it("an error whose fields can't be read is named as such", () => {
  const unreadable = (field: string) =>
    Object.defineProperty(new Error("zebra"), field, {
      get() {
        throw new Error("zebra");
      },
    });
  expect([errorCode(unreadable("status")), errorCode(unreadable("message")), parseSafeMessage(unreadable("message"))]).toEqual(Array(3).fill("unreadable error"));
});

it("reads a stack with a very long line at once, and goes on to the next frame", () => {
  const err = new Error("no code here");
  const at = (...frames: string[]) => {
    err.stack = ["Error: no code here", ...frames.map((frame) => `    at ${frame}`)].join("\n");
    return errorCode(err);
  };
  const start = performance.now();
  expect(at(`${"a (".repeat(200_000)}x`, "Object.run [as go] (/srv/app (1)/run.ts:12:3)")).toContain("at Object.run [as go] run.ts:12");
  expect(performance.now() - start).toBeLessThan(1000);
  expect(at("native", "file:///srv/app/main.ts:7:1")).toContain("at main.ts:7");
  expect(at("run (C:\\app\\run.ts:5:9)")).toContain("at run run.ts:5");
});
