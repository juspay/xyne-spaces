import { expect, it } from "vitest";
import { errorForLog, mimeForLog, replyForLog } from "./log-fields.js";

it("a service's error reply is its code or type, else its length", () => {
  expect(replyForLog(JSON.stringify({ error: { code: "context_length_exceeded", type: "x", message: "zebra" } }))).toBe("context_length_exceeded");
  expect(replyForLog(JSON.stringify({ error: { code: "429", type: "rate_limit_error" } }))).toBe("rate_limit_error");
  expect(replyForLog(JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED" } }))).toBe("PERMISSION_DENIED");
  expect(replyForLog(JSON.stringify({ error: { code: 400, type: "None", message: "litellm.ContextWindowExceededError: zebra" } }))).toBe("ContextWindowExceededError");
  expect(replyForLog(JSON.stringify({ error: { code: 429 } }))).toBe("429");
  expect(replyForLog(JSON.stringify({ error: "ref-unavailable" }))).toBe("ref-unavailable");
  for (const body of ["", "null", "a zebra", '{"error":{"code":"zebra', JSON.stringify({ error: "a zebra" }), JSON.stringify({ zebra: 1 })]) {
    expect(replyForLog(body)).toBe(`${body.length} chars`);
  }
});

const body = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "zebra" } });
const withFields = (fields: object) => Object.assign(new Error("a zebra"), fields);

it.each([
  [`400 ${body}`, "400 invalid_request_error"],
  [new Error(`Provider x returned a terminal error after exhausting auto-retries: 400 ${body}`), "Error 400 invalid_request_error"],
  [new Error("LiteLLM error: 503 zebra"), "Error 503"],
  [withFields({ status: 403 }), "Error 403"],
  [withFields({ statusCode: 409, reason: "not-granted" }), "Error 409 not-granted"],
  [withFields({ code: 404 }), "Error 404"],
  [withFields({ name: "S3Error", $metadata: { httpStatusCode: 404 } }), "S3Error 404"],
  [withFields({ code: "ENOENT", path: "/zebra.md" }), "Error ENOENT"],
  [new TypeError("fetch failed", { cause: Object.assign(new Error("connect 10.0.0.1"), { code: "ECONNREFUSED" }) }), "TypeError ECONNREFUSED"],
  [new Error('Spaces API 403: {"error":"a zebra"}'), "Error 403"],
  [new Error("data plane /v1/tool: 403 not-granted"), "Error 403 not-granted"],
  ["422 data plane: ref-unavailable", "422 ref-unavailable"],
  ["Provider finish_reason: content_filter", "content_filter"],
  ["400 litellm.Timeout: zebra", "400 Timeout"],
  ["You have hit your ChatGPT usage limit (zebra plan).", "usage limit"],
  ["zebra: Quota Exceeded", "Quota Exceeded"],
  [new Error("Slack files.completeUploadExternal failed: missing_scope"), "Error missing_scope"],
  ["Connection error.", "Connection error"],
  ["CLAW_ZEBRA_URL not configured", "CLAW_ZEBRA_URL not configured"],
  ["llm-timeout", "llm-timeout"],
  ['429 {"error":{"code":429}}', "429"],
])("%s is its name, status and code", (err, expected) => {
  expect(errorForLog(err)).toBe(expected);
});

it.each(["connect to host:443", "bad JSON at position 503", "500 ms", "failed after 500 ms", "failed 500 files", "error 500 records"])("no status is read from %s", (message) => {
  expect(errorForLog(message)).toBe(`${message.length} chars`);
});

it("an error with neither is its name, its message's length and where it was thrown", () => {
  const err = new Error("a zebra\n    at zebra (/zebra.ts:1:1)");
  expect(errorForLog(err)).toMatch(/^Error 36 chars at log-fields\.test\.ts:\d+$/);
  err.stack = `Error: ${err.message}\n    at ${"a (".repeat(200_000)}\n    at native\n    at run (file:///srv/app (1)/run.ts:12:3)`;
  expect(errorForLog(err)).toBe("Error 36 chars at run.ts:12");
  expect(errorForLog("a zebra")).toBe("7 chars");
});

it("anything can be thrown", () => {
  for (const value of [undefined, null, 5, Symbol("x")]) expect(errorForLog(value)).toMatch(/^\d+ chars$/);
  const unreadable = Object.defineProperty(new Error("zebra"), "status", { get: () => { throw new Error("zebra"); } });
  for (const value of [unreadable, Object.create(null)]) expect(errorForLog(value)).toBe("unreadable error");
});

it("a content type is printed without its parameters", () => {
  expect(mimeForLog('application/pdf; name="zebra.pdf"')).toBe("application/pdf");
  expect(mimeForLog("image/svg+xml")).toBe("image/svg+xml");
  for (const type of ["zebra.pdf:application/pdf", "zebra", undefined]) expect(mimeForLog(type)).toBe("unknown type");
});

it.each([["data plane "], ["data plane is a service that reads text\n"]])("a long message is read in little time: %j", (part) => {
  const message = part.repeat(Math.ceil(1_000_000 / part.length));
  const started = performance.now();
  expect(errorForLog(message)).toBe(`${message.length} chars`);
  expect(errorForLog(`data plane${" ".repeat(1_000_000)}`)).toBe("1000010 chars");
  expect(performance.now() - started).toBeLessThan(2_000);
});
