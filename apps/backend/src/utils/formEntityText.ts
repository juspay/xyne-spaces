/**
 * A STRING custom field's text is sealed (form_entity_values.textValue): code that compares it
 * with other text decides on its digest (the textDigest fact), never on the text.
 */
import { UnreadableString, derive } from '@xyne/spec';
import { extractTextDigest } from '@xyne/transform';
import { readFacts } from '@/database/readFacts';

/** The digest of each text (null stays null), in one facts call. */
export async function formTextDigests(
  texts: readonly (UnreadableString | null)[],
  workspaceId: string,
): Promise<(string | null)[]> {
  if (texts.every((text) => text === null)) return texts.map(() => null);
  const facts = await readFacts(
    'FormEntityValues',
    texts.map((text) => (text === null ? null : { textValue: text })),
    { textValue: { textDigest: derive.textDigest } },
    workspaceId,
  );
  return facts.map((fact) => fact.textValue?.textDigest ?? null);
}

/**
 * The digest of a value as a STRING field stores it (trimmed): the stored text's digest is the
 * same exactly when the text is. Null for a value that is no text.
 */
export const plainFormTextDigest = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? extractTextDigest(value.trim()) : null;

/** Whether the sealed `text` is the plain `value` (both as stored: trimmed). */
export async function formTextIs(text: UnreadableString, value: unknown, workspaceId: string): Promise<boolean> {
  const [digest] = await formTextDigests([text], workspaceId);
  return digest !== null && digest === plainFormTextDigest(value);
}
