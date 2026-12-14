import type { Request } from 'express';
import { isCiphertextValue } from '@xyne/shared';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { isDekPassthrough } from '@/services/encryption/dekPassthrough';
import { hasTransitCaller, markAnswerTransformed, transitCaller } from '@/middleware/decryptionMiddleware';
import type { AnswerRoute } from '@/services/encryption/types';
import { recordApiAnswer, type ApiAnswerResult } from '@/services/otel/apiMetrics';

/**
 * The answer step of every typed route: storage ciphertext (DEK) in an answer is never sent as it
 * is. Before a JSON answer goes out, the encryption service re-encrypts it to the caller's key
 * (transform-response): a session's transit key (CEK), or, for a call the ingress transit proxy
 * relayed, the proxy's pinned key (GEK). The backend never sees the plaintext.
 *
 * Decided by what the answer holds, not by the route: an answer with DEK ciphertext anywhere in
 * it (a marked `unreadableString()` field, a row read from the read replica, a value a handler
 * passed on) is converted, whatever its request looked like. A request under DEK passthrough
 * (encryptedRoute) is converted as before, even without DEK ciphertext in the answer: the service
 * also encrypts the plaintext fields its config names.
 *
 * Answers without DEK ciphertext, off passthrough, are left to encryptResponseBodyMiddleware as
 * before (plaintext → CEK for a session).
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

/** The same switches encryptedRoute's DEK passthrough uses: stored data is encrypted, and clients get transit keys. */
function answerEncryptionOn(): boolean {
  return config.enc.enableDbEncryption && config.enc.apiClientEncryptionEnabled;
}

/**
 * What to send: the answer as it is (nothing to convert), the converted answer, or a refusal
 * because the answer needs converting and the request names no key to convert it to.
 */
export type CallerAnswer = { kind: 'as-is'; body: unknown } | { kind: 'converted'; body: unknown } | { kind: 'no-key' };

/**
 * `body` for the caller of `req`: its DEK ciphertext re-encrypted to the caller's key. Throws when
 * the encryption service fails or leaves DEK ciphertext behind: such an answer is never sent.
 * `route`: the request `body` answers, for a route's answer (not for an event of a stream).
 */
export async function answerForCaller(req: Request, body: unknown, route?: AnswerRoute): Promise<CallerAnswer> {
  let result: ApiAnswerResult = 'error';
  try {
    const answer = await convertAnswer(req, body, route);
    result = answer.result;
    return answer.answer;
  } finally {
    recordApiAnswer(result);
  }
}

async function convertAnswer(req: Request, body: unknown, route?: AnswerRoute): Promise<{ answer: CallerAnswer; result: ApiAnswerResult }> {
  if (!answerEncryptionOn() || !body || typeof body !== 'object') return { answer: { kind: 'as-is', body }, result: 'off' };
  // A route whose caller needs the stored value itself (contract `answerAsStored`).
  if (req.apiContract?.answerAsStored) return { answer: { kind: 'as-is', body }, result: 'as_stored' };
  const passthrough = isDekPassthrough();
  if (!passthrough && !containsDekCiphertext(body)) return { answer: { kind: 'as-is', body }, result: 'nothing_stored' };
  const caller = transitCaller(req);
  if (!hasTransitCaller(caller)) {
    // Under passthrough with nothing stored in the answer there is nothing to protect: as before.
    return passthrough && !containsDekCiphertext(body)
      ? { answer: { kind: 'as-is', body }, result: 'nothing_stored' }
      : { answer: { kind: 'no-key' }, result: 'no_key' };
  }
  const { body: converted } = await getEncryptionProvider().transformResponse(body, caller, route);
  if (containsDekCiphertext(converted)) {
    throw new Error('the encryption service left storage (DEK) ciphertext in the answer');
  }
  // encryptResponseBodyMiddleware must not encrypt it a second time.
  markAnswerTransformed(req);
  return { answer: { kind: 'converted', body: converted }, result: 'converted' };
}
