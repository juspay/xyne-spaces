/**
 * Records claw-auth keeps in Redis for itself: sessions, queued messages, retries, a run's tokens.
 * Redis is shared with other services, so each is encrypted with a key only claw-auth derives and
 * bound to the place it is kept at: a record opens only where claw-auth wrote it.
 *
 *   `n1.<base64url(iv | tag | ciphertext)>`, AES-256-GCM with the place as additional data.
 *
 * Their keys start with `sealed:`, so a pod of the release before, which kept them plain, never finds
 * one. One that doesn't open reads as absent. This can't tell a deleted record, or an older one put
 * back at the same place.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { CONFIG } from "../config.js";
import { createLogger } from "../logger.js";

const log = createLogger("session-note");

const PREFIX = "n1.";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const noteKey = (): Buffer => createHmac("sha256", CONFIG.sessionSigningKey).update("claw:session-note/v1").digest();

const WARN_EVERY_MS = 60_000;
const warnedAt = new Map<string, number>();

/** One line a minute per kind of record: a run whose record is unreadable reads it on every post. */
function warnUnread(place: string): void {
  const kind = /^(?:sealed:)?(?:claw:|claw-dp:)?[a-z-]*/.exec(place)![0];
  if (Date.now() - (warnedAt.get(kind) ?? 0) < WARN_EVERY_MS) return;
  warnedAt.set(kind, Date.now());
  log.warn(`record not read kind=${kind}`);
}

/** `value` as kept at `place`: its Redis key, plus the field or id when the key holds several. */
export function signNote(place: string, value: unknown): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", noteKey(), iv);
  cipher.setAAD(Buffer.from(place));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** What signNote kept at `place`; null when there is nothing, or it isn't claw-auth's record for `place`. */
export function readNote<T>(place: string, raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    if (!raw.startsWith(PREFIX)) throw new Error("not sealed");
    const bytes = Buffer.from(raw.slice(PREFIX.length), "base64url");
    const decipher = createDecipheriv("aes-256-gcm", noteKey(), bytes.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(place));
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const text = decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES), undefined, "utf8") + decipher.final("utf8");
    return JSON.parse(text) as T;
  } catch {
    warnUnread(place);
    return null;
  }
}
