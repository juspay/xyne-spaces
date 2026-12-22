/**
 * A ticket's TITLE or DESCRIPTION activity. Both are UnreadableStrings, so the activity carries no
 * text: its value is plain `{ field }` (the log shows "updated the title / description"). Whether
 * it changed is decided on the two texts' digests, never on the text.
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
 * The TITLE / DESCRIPTION activity value for a change of `field` from `previous` to `next`, or null
 * when the text is the same (equal digests).
 */
export async function textActivityValue<F extends 'title' | 'description'>(
  field: F,
  previous: Text,
  next: Text,
  workspaceId: string,
): Promise<{ field: F } | null> {
  if (await sameUnreadableText(asUnreadable(previous), asUnreadable(next), workspaceId)) return null;
  return { field };
}
