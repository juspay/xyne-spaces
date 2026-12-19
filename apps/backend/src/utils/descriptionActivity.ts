/**
 * A ticket's DESCRIPTION activity. The description is an UnreadableString, so the activity carries
 * no text: its value is plain `{ field: 'description' }` (the log shows "updated the description").
 * Whether it changed is decided on the two descriptions' digests, never on the text.
 */
import { UnreadableString, derive } from '@xyne/spec';
import { readFacts } from '@/database/readFacts';

/** A text as a caller has it: sealed (read through db, or from a contract) or request text. */
type Text = UnreadableString | string | null | undefined;

export const asUnreadable = (value: Text): UnreadableString | null =>
  value === null || value === undefined ? null : value instanceof UnreadableString ? value : UnreadableString.make(value);

/** Whether two texts are the same, by their digests. */
export async function sameUnreadableText(before: UnreadableString | null, after: UnreadableString | null, workspaceId: string): Promise<boolean> {
  if (before === null || after === null) return before === after;
  const [a, b] = await readFacts('Ticket', [{ description: before }, { description: after }], { description: { textDigest: derive.textDigest } }, workspaceId);
  return a.description?.textDigest === b.description?.textDigest;
}

/**
 * The DESCRIPTION activity value for a change from `previous` to `next`, or null when the text is
 * the same (equal digests).
 */
export async function descriptionActivityValue(
  previous: Text,
  next: Text,
  workspaceId: string,
): Promise<{ field: 'description' } | null> {
  if (await sameUnreadableText(asUnreadable(previous), asUnreadable(next), workspaceId)) return null;
  return { field: 'description' };
}
