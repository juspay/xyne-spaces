import { useMemo, useState } from 'react';

import {
  useSearchResults,
  type SearchResults,
} from '@/src/features/global-search/hooks/use-search-results';
import { buildSearchRequest } from '@/src/features/global-search/utils/search-request';
import type { GlobalSearchTab } from '@/src/features/global-search/utils/search-tabs';
import { isFlagOn } from '@/src/flags';

import { toRequestFilters, type SearchFilters } from '../filters';

/** The rank profile every schema defines; the backend's own default may not be. */
const NATIVE_RANK = 'default_native';

/**
 * One server-searched tab's results for `query` and `filters`, a page at a
 * time. Nothing is sent while the tab is off screen, or until there is text or
 * a filter; off screen it keeps its last results, so coming back to it shows
 * them without building its list again. The request is the classic screen's: a picked channel is searched
 * even if you are not in it, and it is ranked as the backend decides, unless
 * `search.nativeRank` asks for text-only ranking.
 */
export function useServerSearch(
  tab: GlobalSearchTab,
  query: string,
  filters: SearchFilters,
  active: boolean,
): SearchResults {
  const [nativeRank] = useState(() => isFlagOn('search.nativeRank'));
  const request = useMemo(() => {
    if (!active) return null;
    const { chips, structured, onlyMyChannels, exactMatch, includeBotMessages } =
      toRequestFilters(filters);
    return buildSearchRequest({
      tab,
      query,
      chips,
      structured,
      onlyMyChannels,
      includeBotMessages,
      exactMatch,
      rankProfile: nativeRank ? NATIVE_RANK : '',
      scope: null,
    });
  }, [active, filters, nativeRank, query, tab]);
  const [kept, setKept] = useState(request);
  if (active && request !== kept) setKept(request);
  return useSearchResults(active ? request : kept);
}
