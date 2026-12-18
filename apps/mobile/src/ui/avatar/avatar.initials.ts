/**
 * Up to two letters, from the first two words of the name ("RS", "KS"); "?"
 * when there is none.
 *
 * Not the classic `getInitials`, which returns one. The new design draws two,
 * and one letter in a 32px squircle reads as a placeholder rather than a person.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map(word => Array.from(word)[0] ?? '');
  const initials = letters.join('').toUpperCase();
  return initials.length > 0 ? initials : '?';
}
