import type { Request } from 'express';
import { isCiphertextValue } from '@xyne/shared';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { hasTransitCaller, markAnswerTransformed, transitCaller } from '@/middleware/decryptionMiddleware';
import { recordApiAnswer, type ApiAnswerResult } from '@/services/otel/apiMetrics';

/**
 * The answer step of every typed route: storage ciphertext (DEK) in an answer is never sent as it
 * is. Before a JSON answer goes out, the encryption service re-encrypts it to the caller's key
 * (transform-response): a session's transit key (CEK), or, for a call the ingress transit proxy
 * relayed, the proxy's pinned key (GEK). The backend never sees the plaintext.
 *
 * Decided by what the answer holds, not by the route: an answer with DEK ciphertext anywhere in
 * it (a marked `unreadableString()` field, a row read from the read replica, a value a handler
 * passed on) is converted, whatever its request looked like.
 *
 * Answers without DEK ciphertext are left to encryptResponseBodyMiddleware as before (plaintext →
 * CEK for a session).
 */

/** Transit ciphertext names a transit key (`tk-…`): a session's or a proxy's. Anything else is storage (DEK) ciphertext. */
const TRANSIT_CIPHERTEXT = /^ENC:v\d+\|tk-/;

/** Whether `value` is storage (workspace DEK) ciphertext, which no client can open. */
export function isDekCiphertext(value: unknown): value is string {
  return isCiphertextValue(value) && !TRANSIT_CIPHERTEXT.test(value);
}

/** Whether `value` is, or holds at any depth, storage (DEK) ciphertext. */
export function containsDekCiphertext(value: unknown): boolean {
  if (typeof value === 'string') return isDekCiphertext(value);
  if (Array.isArray(value)) return value.some(containsDekCiphertext);
  if (value && typeof value === 'object') return Object.values(value).some(containsDekCiphertext);
  return false;
}

/** Stored data is encrypted, and clients get transit keys. */
export function answerEncryptionOn(): boolean {
  return config.enc.enableDbEncryption;
}

/**
 * What to send: the answer as it is (nothing to convert), the converted answer, or a refusal
 * because the answer needs converting and the request names no key to convert it to.
 */
export type CallerAnswer = { kind: 'as-is'; body: unknown } | { kind: 'converted'; body: unknown };

/**
 * `body` for the caller of `req`: its DEK ciphertext re-encrypted to the caller's key, only under
 * `workspaceId`'s keys (the workspace the request is for; the encryption service refuses any
 * other). Throws when the encryption service fails or leaves DEK ciphertext behind: such an
 * answer is never sent.
 */
export async function answerForCaller(req: Request, body: unknown, workspaceId: string | undefined): Promise<CallerAnswer> {
  let result: ApiAnswerResult = 'error';
  try {
    const answer = await convertAnswer(req, body, workspaceId);
    result = answer.result;
    return answer.answer;
  } finally {
    recordApiAnswer(result);
  }
}

/**
 * A server-sent event stream for the caller of `req`: each frame's stored ciphertext re-encrypted
 * to the caller's key, as a JSON answer's is (answerForCaller), and counted once for the stream.
 * A frame's data (its `data:` lines, joined) is JSON, converted as an answer body and sent as one
 * `data:` line; a frame with no ciphertext goes as it is. Data that holds ciphertext but is not
 * JSON ends the stream: stored ciphertext is never sent as it is.
 */
export async function* framesForCaller(req: Request, frames: AsyncIterable<string>): AsyncIterable<string> {
  let result: ApiAnswerResult = 'nothing_stored';
  try {
    for await (const frame of frames) {
      if (!frame.includes('ENC:v')) {
        yield frame;
        continue;
      }
      const lines = frame.split('\n');
      const dataAt = lines.findIndex((line) => line.startsWith('data:'));
      const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(line.startsWith('data: ') ? 6 : 5));
      let body: unknown;
      try {
        body = JSON.parse(data.join('\n'));
      } catch {
        // Any word of the frame that is stored ciphertext: the caller could not open it.
        if (frame.split(/[\s"]+/).some(isDekCiphertext)) throw new Error('an event holds storage (DEK) ciphertext outside JSON data');
        yield frame;
        continue;
      }
      const converted = await convertAnswer(req, body, req.user?.workspaceId);
      if (converted.result === 'converted' || result === 'nothing_stored') result = converted.result;
      const rest = lines.filter((line) => !line.startsWith('data:'));
      rest.splice(Math.min(dataAt, rest.length), 0, `data: ${JSON.stringify(converted.answer.body)}`);
      yield rest.join('\n');
    }
  } catch (error) {
    result = 'error';
    throw error;
  } finally {
    recordApiAnswer(result);
  }
}

async function convertAnswer(req: Request, body: unknown, workspaceId: string | undefined): Promise<{ answer: CallerAnswer; result: ApiAnswerResult }> {
  if (!answerEncryptionOn() || !body || typeof body !== 'object') return { answer: { kind: 'as-is', body }, result: 'off' };
  // A route whose caller needs the stored value itself (contract `answerAsStored`).
  if (req.apiContract?.answerAsStored) return { answer: { kind: 'as-is', body }, result: 'as_stored' };
  // JSON kept as text in a field (a workflow step's `data`, a run's `context`, a reply body inside
  // them) holds its values where the check below does not look: each such text goes to the
  // encryption service as the JSON it is, and comes back as text.
  const opened = openStoredJsonTexts(body);
  if (!containsDekCiphertext(opened)) return { answer: { kind: 'as-is', body }, result: 'nothing_stored' };
  const caller = transitCaller(req);
  // A caller with no key to convert to (another service): the stored ciphertext goes as it is.
  if (!hasTransitCaller(caller)) return { answer: { kind: 'as-is', body }, result: 'no_key' };
  const { body: answer } = await getEncryptionProvider().transformResponse(opened, caller, workspaceId);
  if (containsDekCiphertext(answer)) {
    throw new Error('the encryption service left storage (DEK) ciphertext in the answer');
  }
  // encryptResponseBodyMiddleware must not encrypt it a second time.
  markAnswerTransformed(req);
  return { answer: { kind: 'converted', body: closeStoredJsonTexts(answer) }, result: 'converted' };
}

/** Stands for a JSON text while the answer is converted: `{ [STORED_JSON_TEXT]: { text, values } }`, its stored values beside it. */
const STORED_JSON_TEXT = '__storedJsonText';
type StoredJsonText = { text: string; values: string[] };

/** A stored value inside text: ciphertext needs no escaping in JSON, so it is found at any depth (a JSON text inside a JSON text too). */
const STORED_IN_TEXT = /ENC:v\d+\|(?!tk-)[A-Za-z0-9_-]+\|[A-Za-z0-9+/]+={0,2}/g;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/**
 * `value` with every JSON text that holds storage ciphertext, at any depth, as a stand-in naming
 * the stored values in it, which the encryption service converts. The text itself is kept as it
 * is, not parsed: its numbers and formatting come back unchanged. Copied only where something
 * changed: an answer without such text is returned as it is.
 */
function openStoredJsonTexts(value: unknown): unknown {
  if (typeof value === 'string') {
    if ((value[0] !== '{' && value[0] !== '[') || !value.includes('ENC:v')) return value;
    const values = (value.match(STORED_IN_TEXT) ?? []).filter(isDekCiphertext);
    return values.length === 0 ? value : { [STORED_JSON_TEXT]: { text: value, values } satisfies StoredJsonText };
  }
  if (Array.isArray(value)) {
    const items = value.map(openStoredJsonTexts);
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).map(([key, inner]) => [key, openStoredJsonTexts(inner)] as const);
    return entries.some(([key, inner]) => inner !== value[key]) ? Object.fromEntries(entries) : value;
  }
  return value;
}

/** The reverse of openStoredJsonTexts: each stand-in back to its text, every stored value in it replaced by its conversion, in order. */
function closeStoredJsonTexts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(closeStoredJsonTexts);
  if (!isPlainObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === STORED_JSON_TEXT) {
    const { text, values } = value[STORED_JSON_TEXT] as StoredJsonText;
    let at = 0;
    return text.replace(STORED_IN_TEXT, (token) => (isDekCiphertext(token) ? values[at++] : token));
  }
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, closeStoredJsonTexts(inner)]));
}
