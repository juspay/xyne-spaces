/**
 * A ticket's DESCRIPTION activity. The description is sealed, so the activity's value is
 * `{ field, oldValue, newValue }` built by compose and encrypted once as a whole
 * (descriptionActivityTemplate); TicketActivity.value is sealed on DESCRIPTION rows only
 * (SEALED_ON_ROW). Whether it changed is decided on the two descriptions' digests, never on the text.
 */
import { descriptionActivityTemplate } from '@xyne/spec';
import { AnyUnreadable, Unreadable, derive } from '@xyne/spec';
import { readFacts } from '@/database/readFacts';
import { composeSafe } from '@/services/encryption/sealedBuilder';

/** A description as a caller has it: sealed (read through db, or from a contract) or request text. */
type Description = Unreadable<string> | string | null | undefined;

const asSealed = (value: Description): Unreadable<string> | null =>
  value === null || value === undefined ? null : value instanceof AnyUnreadable ? value : Unreadable.text(value);

/**
 * The DESCRIPTION activity value for a change from `previous` to `next`, or null when the text is
 * the same (equal digests).
 */
export async function descriptionActivityValue(
  previous: Description,
  next: Description,
  workspaceId: string,
): Promise<Unreadable<string> | null> {
  const before = asSealed(previous);
  const after = asSealed(next);
  if (before === null && after === null) return null;
  if (before !== null && after !== null) {
    const [a, b] = await readFacts('Ticket', [{ description: before }, { description: after }], { description: { textDigest: derive.textDigest } }, workspaceId);
    if (a.description?.textDigest === b.description?.textDigest) return null;
  }
  const result = await composeSafe({ template: descriptionActivityTemplate, inputs: { oldValue: before, newValue: after } }, { workspaceId });
  return result.unchanged ? null : result.value;
}
