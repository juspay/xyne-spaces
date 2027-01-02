import Fuse, { type IFuseOptions } from 'fuse.js';

/** Searches one fixed list. An empty query returns the first `limit` items in order. */
export type Search<T> = (query: string, limit: number) => T[];

type Named = { name: string };
type Person = Named & { email: string };

const COMMON_OPTIONS = {
  ignoreLocation: true,
  includeScore: true,
  minMatchCharLength: 2,
  isCaseSensitive: false,
} as const;

/** Prefix beats word boundary beats anything fuzzy, whatever Fuse scored them. */
function nameBoost(name: string, query: string): number {
  const lowered = name.toLowerCase();
  if (lowered.startsWith(query)) return 10;
  if (lowered.includes(` ${query}`)) return 5;
  return 0;
}

/** Fuse reads a longer query in pieces of its own, which `searchPieces` does not follow. */
const FUSE_MAX_QUERY = 32;

/**
 * Parts of the query, at least one of which is in every text Fuse can match. It allows
 * `length * threshold` typos, so of one part more than that, one has no typo in it.
 */
function searchPieces(query: string, threshold: number): string[] {
  const count = Math.floor(query.length * threshold + 1e-9) + 1;
  return Array.from({ length: count }, (_, i) =>
    query.slice(
      Math.floor((i * query.length) / count),
      Math.floor(((i + 1) * query.length) / count),
    ),
  );
}

/**
 * Ranks like `searchUsers` / `searchChannels` in `@xyne/shared`, but those build a
 * Fuse index on every call. Fuse is slow over thousands of people, so it is given
 * only those a plain text check cannot rule out; the matches are the same.
 */
function createSearch<T extends Named>(
  items: readonly T[],
  options: IFuseOptions<T> & { threshold: number },
  textsOf: (item: T) => string[],
  boost: (item: T, query: string) => number,
): Search<T> {
  let index: Fuse<T> | null = null;
  let texts: string[][] | null = null;

  const fuseFor = (query: string): Fuse<T> => {
    if (query.length <= FUSE_MAX_QUERY) {
      texts ??= items.map(item => textsOf(item).map(text => text.toLowerCase()));
      // `minMatchCharLength` leaves one letter matching only twice in a row, or as the whole text.
      const pieces = query.length === 1 ? [query + query] : searchPieces(query, options.threshold);
      const possible = items.filter((_, i) =>
        texts?.[i]?.some(text => text === query || pieces.some(piece => text.includes(piece))),
      );
      // Most of the list: the index kept for all of it costs less than a new one.
      if (possible.length <= items.length / 2) return new Fuse(possible, options);
    }
    index ??= new Fuse(items, options);
    return index;
  };

  return (rawQuery, limit) => {
    const query = rawQuery.trim();
    if (!query) return items.slice(0, limit);

    const lowered = query.toLowerCase();

    return fuseFor(lowered)
      .search(query)
      .map(hit => ({ item: hit.item, score: (hit.score ?? 1) - boost(hit.item, lowered) }))
      .sort((a, b) => a.score - b.score || a.item.name.localeCompare(b.item.name))
      .slice(0, limit)
      .map(hit => hit.item);
  };
}

export function createPeopleSearch<T extends Person>(people: readonly T[]): Search<T> {
  return createSearch(
    people,
    {
      ...COMMON_OPTIONS,
      keys: [
        { name: 'name', weight: 2 },
        { name: 'email', weight: 1 },
      ],
      threshold: 0.2,
    },
    person => [person.name, person.email],
    (person, query) =>
      nameBoost(person.name, query) || (person.email.toLowerCase().startsWith(query) ? 2 : 0),
  );
}

export function createNameSearch<T extends Named>(items: readonly T[]): Search<T> {
  return createSearch(
    items,
    { ...COMMON_OPTIONS, keys: ['name'], threshold: 0.3 },
    item => [item.name],
    (item, query) => nameBoost(item.name, query),
  );
}
