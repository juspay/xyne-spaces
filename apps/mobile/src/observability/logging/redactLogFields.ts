import { ServerWordedError } from '@/src/services/http/request-errors';

import type { JsonObject, JsonValue, NormalizedLogFields } from './types';

const REDACTED_VALUE = '[Redacted]';

const SENSITIVE_FIELD_NAMES: ReadonlySet<string> = new Set([
  'authorization',
  'password',
  'passcode',
  'pin',
  'otp',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'pushtoken',
  'apikey',
  'clientsecret',
  'cookie',
  'setcookie',
  'secret',
  'privatekey',
  'credential',
  'credentials',
  'email',
  'emailid',
]);

/** Fields that hold an error's text. Its quotes can hold what a server or a member wrote. */
const ERROR_TEXT_FIELD_NAMES: ReadonlySet<string> = new Set(['error', 'errormessage']);

const SENSITIVE_STRING_PATTERNS: readonly [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [Redacted]'],
  [
    /([?&](?:access_token|api[_-]?key|client_secret|id_token|refresh_token|secret|signature|token)=)[^&#\s]*/gi,
    '$1[Redacted]',
  ],
];

function normalizeFieldName(fieldName: string): string {
  return fieldName.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

export function redactLogString(value: string): string {
  return SENSITIVE_STRING_PATTERNS.reduce(
    (redacted, [pattern, replacement]) => redacted.replace(pattern, replacement),
    value,
  );
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function redactJsonObject(value: JsonObject): JsonObject {
  const redacted: Record<string, JsonValue> = {};

  for (const [fieldName, fieldValue] of Object.entries(value)) {
    const normalizedFieldName = normalizeFieldName(fieldName);
    const isErrorText =
      typeof fieldValue === 'string' && ERROR_TEXT_FIELD_NAMES.has(normalizedFieldName);

    redacted[fieldName] = SENSITIVE_FIELD_NAMES.has(normalizedFieldName)
      ? REDACTED_VALUE
      : redactJsonValue(isErrorText ? maskQuotedText(fieldValue) : fieldValue);
  }

  return redacted;
}

function redactJsonValue(value: JsonValue): JsonValue {
  if (typeof value === 'string') {
    return redactLogString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item: JsonValue) => redactJsonValue(item));
  }

  if (isJsonObject(value)) {
    return redactJsonObject(value);
  }

  return value;
}

export function redactLogFields(fields: NormalizedLogFields): NormalizedLogFields {
  return redactJsonObject(fields);
}

/** The JavaScript engine words these itself. Any other error can quote a server or a member. */
const ENGINE_ERRORS: ReadonlySet<string> = new Set(['TypeError', 'ReferenceError', 'RangeError']);

/** The error to send in a crash report: its kind and where it happened, without its text. */
export function toReportableError(error: unknown): Error {
  const { name, message, stack } = error instanceof Error ? error : new Error();
  const reportable = new Error(
    ENGINE_ERRORS.has(name) ? redactLogString(message) : 'Message left out',
  );
  // The stack starts with the message, and a line of it can look like a frame.
  const frames = String(stack ?? '')
    .replace(message, () => '')
    .split('\n')
    .filter(line => /^\s*(at |\d+\s+\S+\s+0x)/.test(line));
  reportable.name = name;
  reportable.stack = [`${name}: ${reportable.message}`, ...frames].join('\n');
  return reportable;
}

/** The error to send in a log. Its text says what failed, but not what it quotes. */
export function toLoggableError(error: Error): Error {
  if (error instanceof ServerWordedError) return toReportableError(error);
  const { name, message, stack } = error;
  const masked = ENGINE_ERRORS.has(name) ? message : maskQuotedText(message);
  if (masked === message) return error;
  const loggable = new Error(masked);
  loggable.name = name;
  loggable.stack = String(stack ?? '').replace(message, () => masked);
  return loggable;
}

/** The status and the native code of an error: why it failed, without quoting anyone. */
export function readErrorCodes(error: Error): { statusCode?: number; code?: string | number } {
  const { statusCode, status, code } = error as Error & Record<string, unknown>;
  const httpStatus = statusCode ?? status;
  return {
    ...(typeof httpStatus === 'number' ? { statusCode: httpStatus } : {}),
    ...(typeof code === 'number' || (typeof code === 'string' && /^[\w.-]{1,64}$/.test(code))
      ? { code }
      : {}),
  };
}

/** Our server's errors quote the names people typed: `Board with name 'x' already exists`. */
export function maskQuotedText(value: string): string {
  return value.replace(/".*"|(?<!\w)'.*'(?!\w)/gs, '[…]');
}
