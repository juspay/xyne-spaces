import { sameFormEntityValue, textHashOfFingerprintFilterValue, type FormEntityValueRead } from '@xyne/shared';
import { UnreadableString } from '@xyne/spec';
import { setTextHashKey, textHash } from '@xyne/transform';
import { config as appConfig } from '@/config/env';

/**
 * Gives the shared transformer FORM_FIELD_TEXT_HASH_KEY (validated in config/env.ts), so the
 * textHash fact and the query-side hashes below use one implementation. Called once at startup
 * by the API server and the worker. Changing the key means recomputing every stored textHash.
 */
export function initTextHashKey(): void {
  setTextHashKey(appConfig.formFieldTextHashKey);
}

/** textHash for a STRING custom-field value: hex HMAC-SHA256 of the lowercased, trimmed text. */
export const formEntityValueTextHash = textHash;

/** textHash a text filter value stands for: a fingerprint value (`fp` + 64 hex) names it, typed text is hashed. */
export const filterTextHash = (value: string): string => textHashOfFingerprintFilterValue(value) ?? textHash(value);

/** What a stored value is compared by: sealed text by its hash, anything else by its value. */
export const comparableFormValue = (stored: {
  value: FormEntityValueRead | UnreadableString;
  textHash: string | null;
}): FormEntityValueRead => (stored.value instanceof UnreadableString ? stored.textHash : stored.value);

/** textHash of a value, null when it is blank. A list counts as its first item. */
export const textHashOrNull = (value: unknown): string | null => {
  const text = String((Array.isArray(value) ? value[0] : value) ?? '');
  return text.trim() === '' ? null : textHash(text);
};

/** Whether `value` is what is already stored. Sealed text is compared by its hash, which ignores case. */
export const sameStoredValue = (
  stored: { value: FormEntityValueRead | UnreadableString; textHash: string | null },
  value: unknown,
): boolean =>
  stored.value instanceof UnreadableString
    ? stored.textHash === textHashOrNull(value)
    : sameFormEntityValue(stored.value, value);
