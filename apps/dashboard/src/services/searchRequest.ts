import { prepareSearchText } from '@xyne/shared';
import type { AxiosResponse } from 'axios';
import { getEncryptionState } from '../machines/encryptionMachine';
import { apiInstance } from './clients/apiClient';

const SEARCH_URL = '/vespaSearch';

/** With client encryption on, only this browser and the Vespa gateway may read what is searched for. */
export function isSearchTextEncrypted(): boolean {
  return getEncryptionState().apiClientEncryptionEnabled;
}

/** A searched text for analytics: empty when it is encrypted, so only its length is reported. */
export function reportableSearchText(text: string): string {
  return isSearchTextEncrypted() ? '' : text;
}

/**
 * Searches for a typed text. The text travels in the body, where the encryption interceptor encrypts it, and never in
 * the address. What the backend would read from it (exact phrase, number of words) is worked out here.
 * `phrases: false` for a search where quotes have no meaning.
 */
export function postTextSearch<T>(
  query: string,
  filters: Record<string, unknown>,
  { signal, phrases = true }: { signal?: AbortSignal | undefined; phrases?: boolean } = {},
): Promise<AxiosResponse<T>> {
  const { text, ...queryInfo } = prepareSearchText(query, { phrases });
  return apiInstance.post<T>(
    SEARCH_URL,
    { ...(text && { q: text }), queryInfo, filters },
    signal ? { signal } : {},
  );
}

/** A search that is not ranked by a text: `text`, when given, is only matched against one field, as it is. */
export function postSearch<T>(
  filters: Record<string, unknown>,
  { text, signal }: { text?: string; signal?: AbortSignal | undefined } = {},
): Promise<AxiosResponse<T>> {
  return apiInstance.post<T>(
    SEARCH_URL,
    { ...(text && { q: text }), filters },
    signal ? { signal } : {},
  );
}
