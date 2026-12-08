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
