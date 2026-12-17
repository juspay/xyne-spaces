/**
 * A ticket's DESCRIPTION activity. The description is sealed, so the activity's value is
 * `{ field, oldValue, newValue }` built by compose and encrypted once as a whole
 * (descriptionActivityTemplate); TicketActivity.value is sealed on DESCRIPTION rows only
 * (SEALED_ON_ROW). Whether it changed is decided on the two descriptions' digests, never on the text.
 */
import { descriptionActivityTemplate } from '@xyne/spec';
import { UnreadableString, derive } from '@xyne/spec';
import { readFacts } from '@/database/readFacts';
import { composeSafe } from '@/services/encryption/sealedBuilder';

/** A text as a caller has it: sealed (read through db, or from a contract) or request text. */
type Text = UnreadableString | string | null | undefined;

export const asSealed = (value: Text): UnreadableString | null =>
  value === null || value === undefined ? null : value instanceof UnreadableString ? value : UnreadableString.make(value);

/** Whether two texts are the same, by their digests. */
export async function sameSealedText(before: UnreadableString | null, after: UnreadableString | null, workspaceId: string): Promise<boolean> {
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
): Promise<UnreadableString | null> {
  const before = asSealed(previous);
  const after = asSealed(next);
  if (await sameSealedText(before, after, workspaceId)) return null;
  const result = await composeSafe({ template: descriptionActivityTemplate, inputs: { oldValue: before, newValue: after } }, { workspaceId });
  return result.unchanged ? null : result.value;
}
