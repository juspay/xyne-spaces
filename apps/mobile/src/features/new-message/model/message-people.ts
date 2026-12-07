import type { ListedPerson } from '@/src/features/people-picker/model/people';

/** How many people the list offers before anything is typed. */
export const SUGGESTED_LIMIT = 50;

/**
 * Who to offer before anything is typed: the people you message most
 * recently first, then everyone else from A to Z, up to `limit`. Searching
 * reaches the rest.
 */
export function suggestPeople<P extends ListedPerson>(
  people: readonly P[],
  recentIds: readonly string[],
  selfId: string | undefined,
  limit = SUGGESTED_LIMIT,
): P[] {
  const byId = new Map(people.map(person => [person.id, person]));
  const suggested: P[] = [];
  const taken = new Set<string>();

  for (const id of recentIds) {
    if (suggested.length >= limit) return suggested;
    const person = byId.get(id);
    if (!person || id === selfId || taken.has(id)) continue;
    suggested.push(person);
    taken.add(id);
  }

  const rest = people
    .filter(person => person.id !== selfId && !taken.has(person.id))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  for (const person of rest) {
    if (suggested.length >= limit) break;
    suggested.push(person);
  }
  return suggested;
}

/**
 * Search results with the people you message first, most recent first, and
 * the rest in the search's own order. You are left out.
 */
export function rankMessageResults<P extends ListedPerson>(
  results: readonly P[],
  recentIds: readonly string[],
  selfId: string | undefined,
): P[] {
  const rank = new Map(recentIds.map((id, index) => [id, index]));
  return results
    .filter(person => person.id !== selfId)
    .map((person, index) => ({ person, index }))
    .sort(
      (a, b) =>
        (rank.get(a.person.id) ?? Infinity) - (rank.get(b.person.id) ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ person }) => person);
}
