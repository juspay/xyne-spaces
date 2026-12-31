import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate, type NavigateOptions } from 'react-router-dom';
import {
  ALL_FILTER_PARAM_KEYS,
  buildQueryText,
  readFiltersFromParams,
} from '../search/filterRegistry';
import { DEFAULT_SEARCH_FILTERS } from '../search/filterModel';

// Re-exported so existing importers keep working; the model itself lives in filterModel.
export {
  DEFAULT_SEARCH_FILTERS,
  resolveDateKeyword,
  type SearchResultsFilters,
  type StructuredSearchFilters,
} from '../search/filterModel';

/**
 * True when results-page params carry a search worth restoring — text or any filter. A search
 * can be filters-only (`in:#eng status:todo` with no words), so testing the query alone
 * would treat a perfectly good search as empty.
 */
export function hasAnySearchState(params: URLSearchParams): boolean {
  if (params.get('query')?.trim() || params.get('display')?.trim()) return true;
  // `tab`, `sort` and `rank` count too: each is written only when it differs from the
  // default (see writeFiltersToParams), so their presence means a deliberate choice —
  // picking the Tickets tab narrows the results exactly like any other filter.
  return ALL_FILTER_PARAM_KEYS.some(key => Boolean(params.get(key)));
}

/**
 * The results page's search (text and filters) is kept in its history entry's state, never in its
 * address, which servers, their logs and other sites get to see. The browser gives the state back
 * on a reload and on Back/Forward; a copied address opens an empty page.
 */
const SEARCH_STATE_KEY = 'xyneSearch';

interface PageLocation {
  search: string;
  hash: string;
  state?: unknown;
}

/** Navigation state that opens the results page on `params`. */
export function searchPageState(params: URLSearchParams): Record<string, string> {
  return { [SEARCH_STATE_KEY]: params.toString() };
}

/** The search an old link has in its address, after the `?` or the `#`; null when there is none. */
function searchInAddress({ search, hash }: PageLocation): string | null {
  const parts = [search.slice(1), hash.slice(1)];
  return parts.find(part => hasAnySearchState(new URLSearchParams(part))) ?? null;
}

/** The search the results page at `location` is on. */
export function readSearchPageParams(location: PageLocation): URLSearchParams {
  const kept = (location.state as Record<string, unknown> | null | undefined)?.[SEARCH_STATE_KEY];
  return new URLSearchParams(typeof kept === 'string' ? kept : (searchInAddress(location) ?? ''));
}

/** The window's address with the results page's search, to tell whether the user has moved on. */
export function currentPageHref(): string {
  const { pathname, search } = window.location;
  const { usr } = (window.history.state ?? {}) as { usr?: Record<string, unknown> | null };
  const kept = usr?.[SEARCH_STATE_KEY];
  return pathname + (typeof kept === 'string' ? `?${kept}` : search);
}

type SearchParamsUpdate = URLSearchParams | ((prev: URLSearchParams) => URLSearchParams);

/**
 * `useSearchParams` for the results page, over the entry's state. `inAddress`: the page was opened
 * from an old link, whose search is still in the address; the next write takes it out.
 */
export function useSearchPageParams(): [
  params: URLSearchParams,
  setParams: (next: SearchParamsUpdate, options?: NavigateOptions) => void,
  inAddress: boolean,
] {
  const location = useLocation();
  const navigate = useNavigate();
  const current = readSearchPageParams(location).toString();
  const params = useMemo(() => new URLSearchParams(current), [current]);
  const setParams = useCallback(
    (next: SearchParamsUpdate, options?: NavigateOptions): void => {
      const value = typeof next === 'function' ? next(params) : next;
      void navigate({ search: '' }, { ...options, state: searchPageState(value) });
    },
    [navigate, params],
  );
  return [params, setParams, searchInAddress(location) !== null];
}

/**
 * The structured filters rendered back into the typed syntax the palette speaks. Status,
 * board, tags and dates have no chip of their own, so text is how they survive the trip
 * back into the search box — `parseSearchFilters` re-reads them on the other side.
 *
 * Built from the registry, so a new text-carried filter needs no change here.
 */
export function structuredFiltersToQueryText(params: URLSearchParams): string {
  const filters = { ...DEFAULT_SEARCH_FILTERS, ...readFiltersFromParams(params, {}) };
  return buildQueryText(filters);
}

const LAST_SEARCH_STATE_KEY = 'xyne:last-search-state';

export function saveLastSearchState(search: string): void {
  try {
    sessionStorage.setItem(LAST_SEARCH_STATE_KEY, search);
  } catch {
    // Private mode / storage disabled — restore just falls back to the palette's snapshot.
  }
}

export function readLastSearchState(): URLSearchParams | null {
  try {
    const raw = sessionStorage.getItem(LAST_SEARCH_STATE_KEY);
    return raw ? new URLSearchParams(raw) : null;
  } catch {
    return null;
  }
}

export function clearLastSearchState(): void {
  try {
    sessionStorage.removeItem(LAST_SEARCH_STATE_KEY);
  } catch {
    // Nothing to do — a stale entry is cleared on the next successful write.
  }
}
