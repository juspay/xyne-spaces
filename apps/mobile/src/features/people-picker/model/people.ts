/** The least a person needs for the list to place them. */
export type ListedPerson = { id: string; name: string };

/** Everyone but you, from A to Z: the list before anything is typed. */
export function browsePeople<P extends ListedPerson>(
  people: readonly P[],
  selfId: string | undefined,
): P[] {
  return people
    .filter(person => person.id !== selfId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** Search results, best first as the search ranked them, without you. */
export function searchPeople<P extends ListedPerson>(
  results: readonly P[],
  selfId: string | undefined,
): P[] {
  return results.filter(person => person.id !== selfId);
}
