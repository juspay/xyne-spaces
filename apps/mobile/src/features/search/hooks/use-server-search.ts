import { useMemo, useState } from 'react';

import {
  useSearchResults,
  type SearchResults,
} from '@/src/features/global-search/hooks/use-search-results';
import { buildSearchRequest } from '@/src/features/global-search/utils/search-request';
import type { GlobalSearchTab } from '@/src/features/global-search/utils/search-tabs';
import { isFlagOn } from '@/src/flags';

/** The rank profile every schema defines; the backend's own default may not be. */
const NATIVE_RANK = 'default_native';

/**
 * One server-searched tab's results for `query`, a page at a time. Nothing is
 * sent until there is text. The request is the classic screen's, with its
 * defaults: only channels you are in, no bots, ranked as the backend decides,
 * unless `search.nativeRank` asks for text-only ranking.
 */
export function useServerSearch(tab: GlobalSearchTab, query: string): SearchResults {
  const [nativeRank] = useState(() => isFlagOn('search.nativeRank'));
  const request = useMemo(
    () =>
      buildSearchRequest({
        tab,
        query,
        chips: [],
        onlyMyChannels: true,
        includeBotMessages: false,
        exactMatch: false,
        rankProfile: nativeRank ? NATIVE_RANK : '',
        scope: null,
      }),
    [nativeRank, query, tab],
  );
  return useSearchResults(request);
}
