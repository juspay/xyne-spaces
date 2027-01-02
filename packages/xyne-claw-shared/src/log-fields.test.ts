import { expect, it } from "vitest";
import { errorForLog, mimeForLog, replyForLog } from "./log-fields.js";

it("a service's error reply is its code or type, else its length", () => {
  expect(replyForLog(JSON.stringify({ error: { code: "context_length_exceeded", type: "x", message: "zebra" } }))).toBe("context_length_exceeded");
  expect(replyForLog(JSON.stringify({ error: { code: "429", type: "rate_limit_error" } }))).toBe("rate_limit_error");
  expect(replyForLog(JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED" } }))).toBe("PERMISSION_DENIED");
  expect(replyForLog(JSON.stringify({ error: { code: 400, type: "None", message: "litellm.ContextWindowExceededError: zebra" } }))).toBe("ContextWindowExceededError");
  expect(replyForLog(JSON.stringify({ error: { code: 429 } }))).toBe("429");
  expect(replyForLog(JSON.stringify({ error: "ref-unavailable" }))).toBe("ref-unavailable");
  expect(replyForLog(JSON.stringify({ error: { type: "invalid_request_error", message: "prompt is too long: 9 zebras" } }))).toBe("invalid_request_error prompt is too long");
  expect(replyForLog(JSON.stringify({ success: false, error: "LiteLLM error: 429" }))).toBe("429");
  expect(replyForLog(JSON.stringify({ success: false, error: "LITELLM_API_KEY not set on claw" }))).toBe("LITELLM_API_KEY not set on claw");
  expect(replyForLog(JSON.stringify({ success: false, code: "agent-disabled", error: "a zebra is disabled" }))).toBe("agent-disabled");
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
  [withFields({ name: "WebAPIPlatformError", code: "slack_webapi_platform_error", data: { ok: false, error: "not_in_channel" } }), "WebAPIPlatformError not_in_channel"],
  ["Channel is archived: zebra_letters", "34 chars"],
  ["An API error occurred: channel_not_found", "channel_not_found"],
  ["OAuth error: invalid_grant", "invalid_grant"],
  ["model stopped responding for 120s", "model stopped responding"],
  [withFields({ name: "WebAPIRequestError", code: "slack_webapi_request_error", message: "A request error occurred: connect ECONNREFUSED 10.0.0.1:443" }), "WebAPIRequestError slack_webapi_request_error ECONNREFUSED"],
  [Object.assign(new Error("400 the zebra was terminated"), { status: 400, type: "invalid_request_error" }), "Error 400 invalid_request_error terminated"],
  [Object.assign(new Error("MCP error -32001: Request timed out"), { name: "McpError", code: -32001 }), "McpError -32001 Request timed out"],
  [Object.assign(new Error("MCP error -32000: a zebra"), { name: "McpError", code: -32000 }), "McpError -32000"],
  [`500 ${JSON.stringify({ error: "upstream returned 502 for a zebra" })}`, "500"],
  [`400 ${JSON.stringify({ error: { type: "invalid_request_error", message: "Your credit balance is too low, zebra" } })}`, "400 invalid_request_error credit balance is too low"],
  [new Error("400 provider error 400 (budget_exceeded)"), "Error 400 budget_exceeded"],
  [Object.assign(new Error("400 provider error 400 (key_model_access_denied)"), { status: 400, type: "invalid_request_error" }), "Error 400 key_model_access_denied"],
  ["400 litellm.BadRequestError: zebra, prompt is too long", "400 BadRequestError prompt is too long"],
  [withFields({ httpStatus: 403 }), "Error 403"],
  [withFields({ code: "23505" }), "Error 23505"],
  [withFields({ code: 14 }), "Error 14"],
  [withFields({ status: 503, cause: new TypeError("fetch failed", { cause: Object.assign(new Error("zebra"), { code: "ECONNREFUSED" }) }) }), "Error 503 ECONNREFUSED"],
  ["ENOENT: no such file or directory, open '/zebra.md'", "ENOENT"],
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
  expect(errorForLog(err)).toMatch(/^Error 36 chars at log-fields\.test\.ts:\d+:\d+$/);
  err.stack = `Error: ${err.message}\n    at ${"a (".repeat(200_000)}\n    at native\n    at run (file:///srv/app (1)/run.ts:12:3)`;
  expect(errorForLog(err)).toBe("Error 36 chars at run.ts:12:3");
  err.stack = `Error: ${err.message}\n    at parse (node:internal/deps/undici/undici:5959:19)\n    at x (/app/node_modules/zebra/x.js:1:1)\n    at read (/app/src/read.ts:7:3)`;
  expect(errorForLog(err)).toBe("Error 36 chars at read.ts:7:3");
  err.stack = `Error: ${err.message}\n    at a (/app/src/a.ts:1:2)\n    at b (/app/src/b.ts:3:4)\n    at c (/app/src/c.ts:5:6)`;
  expect(errorForLog(err)).toBe("Error 36 chars at a.ts:1:2 < b.ts:3:4");
  err.stack = `Error: ${err.message}\n    at parse (node:internal/deps/undici/undici:5959:19)`;
  expect(errorForLog(err)).toBe("Error 36 chars at undici:5959:19");
  expect(errorForLog("a zebra")).toBe("7 chars");
});

it("the codes of Prisma, Redis, zod and jsonwebtoken", () => {
  const named = (name: string, message: string, more: object = {}) => errorForLog(Object.assign(new Error(message), { name }, more));
  expect(named("PrismaClientInitializationError", "Can't reach the zebra", { errorCode: "P1001" })).toBe("PrismaClientInitializationError P1001");
  expect(named("ReplyError", "WRONGPASS a zebra")).toBe("ReplyError WRONGPASS");
  expect(named("ZodError", "[a zebra]", { issues: [{ code: "invalid_type", path: ["zebra"] }] })).toBe("ZodError invalid_type");
  expect(named("JsonWebTokenError", "invalid signature")).toBe("JsonWebTokenError invalid signature");
  expect(named("JsonWebTokenError", "jwt audience invalid. expected: zebra")).toBe("JsonWebTokenError jwt audience invalid");
});

it("anything can be thrown", () => {
  for (const value of [undefined, null, 5, Symbol("x")]) expect(errorForLog(value)).toMatch(/^\d+ chars$/);
  const unreadable = Object.defineProperty(new Error("zebra"), "status", { get: () => { throw new Error("zebra"); } });
  for (const value of [unreadable, Object.create(null)]) expect(errorForLog(value)).toBe("unreadable error");
});

it("a content type is printed without its parameters", () => {
  expect(mimeForLog('application/pdf; name="zebra.pdf"')).toBe("application/pdf");
  expect(mimeForLog("image/svg+xml")).toBe("image/svg+xml");
  for (const type of ["zebra.pdf:application/pdf", "zebra", `application/${"z".repeat(101)}`, undefined]) expect(mimeForLog(type)).toBe("unknown type");
});

it.each([["data plane "], ["data plane is a service that reads text\n"]])("a long message is read in little time: %j", (part) => {
  const message = part.repeat(Math.ceil(1_000_000 / part.length));
  const started = performance.now();
  expect(errorForLog(message)).toBe(`${message.length} chars`);
  expect(errorForLog(`data plane${" ".repeat(1_000_000)}`)).toBe("1000010 chars");
  expect(performance.now() - started).toBeLessThan(2_000);
});
