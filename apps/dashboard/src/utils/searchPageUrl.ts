/**
 * The search page keeps its search after the `#` of its address (`/search-results#query=...`).
 * Browsers never send that part, so the words stay out of every server and load balancer log,
 * while a reload or a shared link still opens the search.
 */

/** Whether `pathname` is full-page search (the results page). */
export const isFullPageSearchPath = (pathname: string): boolean =>
  pathname.endsWith('/search-results');

export function searchPageHref(params: URLSearchParams): string {
  const search = params.toString();
  return `/search-results${search ? `#${search}` : ''}`;
}

/** The search an address carries; links from before the `#` have it as `?query=...`. */
export function readSearchPageParams(location: { search: string; hash: string }): URLSearchParams {
  return new URLSearchParams(location.hash ? location.hash.slice(1) : location.search);
}

/** The current address, to tell whether the user has moved on: the search page's search counts. */
export function currentPageHref(): string {
  const { pathname, search, hash } = window.location;
  return pathname + search + (isFullPageSearchPath(pathname) ? hash : '');
}

const carriesSearch = (hash: string): boolean => {
  const params = new URLSearchParams(hash.slice(1));
  return params.has('query') || params.has('display');
};

/** The current page as logs and analytics may record it: never with a search's words. */
export function loggablePage(): { path: string; search: string; hash: string; href: string } {
  const { origin, pathname, search, hash } = window.location;
  const onSearchPage = isFullPageSearchPath(pathname);
  const safeSearch = onSearchPage ? '' : search;
  const safeHash = onSearchPage || carriesSearch(hash) ? '' : hash;
  return {
    path: pathname,
    search: safeSearch,
    hash: safeHash,
    href: origin + pathname + safeSearch + safeHash,
  };
}
