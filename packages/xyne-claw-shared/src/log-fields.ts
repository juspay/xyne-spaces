/**
 * What a log line says of an error, a service's reply or a file, without their text: a message can
 * quote the request it answers.
 */

const CODE = /^[\w.-]{1,64}$/;
/** Values of a code or type field that say nothing. */
const EMPTY_CODE = /^(?:error|none|null|true|false)$/i;
const DIGITS = /^-?\d+$/;
/** Codes a service gives for many causes: the words of the message say more. */
const GENERIC = /^(?:invalid_request_error|BadRequestError|provider-error|slack_webapi_request_error)$/;

/** The first of `values` that is a code; a number only when there is no other. */
function firstCode(...values: unknown[]): string | undefined {
  const codes = values.filter((v) => typeof v === "string" || typeof v === "number").map(String).filter((v) => CODE.test(v) && !EMPTY_CODE.test(v));
  return codes.find((c) => !DIGITS.test(c)) ?? codes[0];
}

/** A service's error reply: its error code or type, else its length. */
export function replyForLog(body: string): string {
  return bodyCode(body) ?? `${body.length} chars`;
}

/** An HTTP status in a message: first, or after a word that announces one, and not a number of the units listed. */
const STATUS =
  /(?:^|\b(?:HTTP|status|status code|error|returned|API|Spaces|upload|Hindsight \w+|data plane[^:]{0,200}|failed|auto-retries)[:=]?\s{0,8}\(?)([45]\d\d)\b(?![.,]?\d|\s*(?:m?s|seconds|bytes|chars|tokens|records|rows|items|files|results|times)\b)/i;

/** Wording of the model clients, the network and our own services that names a cause; printed as it stands in the message. */
const KNOWN =
  /\b(?:E(?:CONNRESET|CONNREFUSED|TIMEDOUT|AI_AGAIN|NOTFOUND|PIPE|NOENT|ACCES|NOSPC)|insufficient_quota|quota[_ -]exceeded|exceeded your current quota|usage limit|out of credits|rate[_ ]limit(?:ed|_exceeded|_error)?|overloaded|(?:authentication|permission)_error|invalid[_ ]api[_ ]key|no api key for provider|credit balance is too low|token (?:is |has )?expired|unauthorized|prompt is too long|maximum context length|exceeds the context window|stream ended (?:without finish_reason|before message_stop)|websocket (?:stream )?closed(?: \d{4})?|websocket error|no stream activity|model stopped responding|slot busy|empty completion|fetch failed|socket hang up|connection error|network error|(?:request )?timed out|(?:gateway )?timeout|bad gateway|service unavailable|internal server error|bad request body|terminated|aborted|cancelled by user|invalid signature|jwt (?:expired|malformed|not active|audience invalid|issuer invalid))\b|^[A-Z][A-Z0-9_]+ not (?:configured|set(?: on claw)?)$/i;

/** The provider's own code in the runtime's answer to a model call (its data-plane.ts), and the class LiteLLM names only in its message. */
const PROVIDER_CODE = /\bprovider error \d{3} \(([\w.-]{1,64})\)/;
const LITELLM_CLASS = /\blitellm\.(\w*(?:Error|Timeout))\b/;

const saysCause = (code: string | undefined): code is string => !!code && !GENERIC.test(code) && !DIGITS.test(code);

/** The clearest of `codes`; when each is missing, a number or one for many causes, with what the message names. */
function withCause(message: string, ...given: (string | undefined)[]): string | undefined {
  const codes = [...given, PROVIDER_CODE.exec(message)?.[1], LITELLM_CLASS.exec(message)?.[1]];
  const clear = codes.find(saysCause);
  if (clear) return clear;
  // MCP's own codes are negative numbers.
  const vague = codes.find((c) => c && !DIGITS.test(c)) ?? codes.find((c) => c?.startsWith("-"));
  return [vague, KNOWN.exec(message)?.[0]].filter(Boolean).join(" ") || given.find(Boolean);
}

/** The code or type in a JSON error body, or what the sentence in its place names. */
function bodyCode(body: string): string | undefined {
  try {
    const { error, code } = JSON.parse(body) as { error?: { code?: unknown; type?: unknown; status?: unknown; message?: unknown }; code?: unknown };
    const sentence = String((typeof error === "string" ? error : error?.message) ?? "");
    return withCause(sentence, firstCode(error, error?.code, error?.type, error?.status, code)) ?? STATUS.exec(sentence)?.[1];
  } catch {
    return undefined;
  }
}

/** The code a message names: in its JSON part, as the last word of a service's refusal, or as a known cause; with `own`, the error's own, when that one says less. */
function messageCode(message: string, own: string | undefined): string | undefined {
  const at = message.indexOf("{");
  const inBody = at < 0 ? undefined : bodyCode(message.slice(at));
  const last = firstCode(
    /\bdata plane[^:]{0,200}: (?:\d{3} )?([a-z][\w-]*)$/i.exec(message)?.[1],
    /^(?:Provider finish_reason|incomplete): ([\w.-]+)$/.exec(message)?.[1],
    /\b(?:failed|error|error occurred|exchange): ([a-z]+(?:_[a-z]+)+)$/i.exec(message)?.[1],
  );
  return withCause(message, inBody, last, own);
}

/** Frames of Node itself and of installed packages. */
const NOT_OURS = /\bnode:|\/node_modules\/(?!.*xyne-claw-)/;

/** `at <file>:<line>:<column>` of the first two frames in files of ours, else of the first in any, read after the message, which can have several lines. */
function thrownAt({ stack, message }: Error): string | undefined {
  if (!stack?.includes(message)) return undefined;
  let other: string | undefined;
  const ours: string[] = [];
  for (const line of stack.slice(stack.indexOf(message) + message.length).split("\n", 20)) {
    const place = line.length < 500 && /^ +at /.test(line) ? /([^/\\()\s]+:\d+:\d+)\)?$/.exec(line) : null;
    if (place && !NOT_OURS.test(line)) ours.push(place[1]!);
    if (ours.length === 2) break;
    if (place) other ??= `at ${place[1]}`;
  }
  return ours.length ? `at ${ours.join(" < ")}` : other;
}

type ErrorFields = { message?: unknown; code?: unknown; errorCode?: unknown; issues?: unknown; reason?: unknown; type?: unknown; status?: unknown; statusCode?: unknown; httpStatus?: unknown; data?: unknown; error?: unknown; cause?: unknown; $metadata?: { httpStatusCode?: unknown } };

/** The code that Redis's own replies start with: WRONGPASS, READONLY. */
const redisCode = (err: unknown, message: string): string | undefined => (err instanceof Error && err.name === "ReplyError" ? /^[A-Z]{3,16}(?= )/.exec(message)?.[0] : undefined);

const fieldsOf = (err: unknown): ErrorFields => (typeof err === "object" && err !== null ? err : {});

/**
 * An error, or an error's message: its name, HTTP status and code, without its text. With neither
 * status nor code, the message's length and where the error was thrown. Never throws.
 */
export function errorForLog(err: unknown): string {
  try {
    if (typeof err === "string" && CODE.test(err)) return err;
    const fields = fieldsOf(err);
    const message = String(fields.message ?? err);
    const status =
      [fields.status, fields.statusCode, fields.httpStatus, fields.$metadata?.httpStatusCode, fields.code].map(String).find((s) => /^[1-5]\d\d$/.test(s)) ?? STATUS.exec(message)?.[1];
    const cause = fieldsOf(fields.cause);
    // Slack's client keeps Slack's own code in `data.error`, and one for all of them in `code`.
    const own = firstCode(fieldsOf(fields.data).error, fields.code, fields.errorCode, redisCode(err, message), fieldsOf(Array.isArray(fields.issues) ? fields.issues[0] : undefined).code, fields.reason, cause.code, fieldsOf(cause.cause).code, fields.type);
    const code = saysCause(own) ? own : messageCode(message, own);
    const name = err instanceof Error ? firstCode(err.name) ?? "Error" : undefined;
    const unknown = status || code ? [] : [`${message.length} chars`, err instanceof Error ? thrownAt(err) : undefined];
    return [name, status, status && code && /^\d{3}$/.test(code) ? undefined : code, ...unknown].filter(Boolean).join(" ");
  } catch {
    return "unreadable error";
  }
}

/** A content type without its parameters, which can hold a file's name. */
export function mimeForLog(type: unknown): string {
  return (typeof type === "string" && /^[\w.+-]{1,100}\/[\w.+-]{1,100}(?=\s{0,8}(?:;|$))/.exec(type)?.[0]) || "unknown type";
}
