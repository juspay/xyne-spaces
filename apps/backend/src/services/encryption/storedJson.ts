/**
 * The text encrypted at rest inside JSON columns. encrypted_field_configs names the columns
 * (`jsonFields`); the columns' contract (@xyne/spec UNREADABLE_PRISMA_JSON_COLUMNS) says what stays plaintext
 * in them, and every other text is encrypted, as in a request body. The two places that encrypt a
 * write, the Prisma extension and the Zero interceptor, find the text and put its ciphertext back
 * with this, so both store a JSON value the same way. The encrypting itself is theirs, with the same
 * `encryptBatch` a whole column goes through.
 */
import { Prisma } from '@prisma/client';
import { isCiphertextValue } from '@xyne/shared';
import { isStoredPlaintext, mapUnreadableText, type StoredJsonRule } from '@xyne/spec';
import { unreadableJsonOfTable } from '@/database/unreadablePrismaColumns';

/** Per table, its String columns: one the rule names holds JSON as text, parsed and written back as text. */
const TEXT_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [
    model.dbName ?? model.name,
    new Set(model.fields.filter((field) => field.type === 'String').map((field) => field.name)),
  ]),
);

/**
 * `table`'s rule for the columns the config turns on. What stays plaintext in them is the
 * contract's, so a column the contract does not have is left as it is (unreadableColumnsProblems
 * reports it): encrypted without its plaintext list, the ids and enums code reads in it would be
 * stored as ciphertext, and stay so.
 */
function ruleOf(table: string, jsonFields: readonly string[] | undefined): StoredJsonRule | undefined {
  if (!jsonFields?.length) return undefined;
  const contract = unreadableJsonOfTable(table);
  return { columns: new Set(jsonFields.filter((column) => contract.columns.has(column))), plaintext: contract.plaintext };
}

/** One JSON column of a write with text still to encrypt. */
export type JsonColumnToEncrypt = {
  column: string;
  /** The column's plain texts that are to be encrypted, in order. */
  texts: string[];
  /** The column's value with each of `texts` replaced by its ciphertext, given in the same order. */
  withCiphertexts(ciphertexts: readonly string[]): unknown;
};

const isPlain = (text: unknown): text is string => typeof text === 'string' && text.length > 0 && !isCiphertextValue(text);

/** A String column's value: the text, or Prisma's `{ set: text }`. */
const textOf = (value: unknown): unknown => (value && typeof value === 'object' && 'set' in value ? value.set : value);

/**
 * The JSON columns of `record` (one row about to be written to `table`) that hold text to encrypt.
 * Text already encrypted (sealed by the client or by compose) stays as it is. A String column must
 * hold JSON: anything else could not be searched for the text and would be stored readable, so it
 * is refused.
 */
export function jsonColumnsToEncrypt(table: string, record: Record<string, unknown>, jsonFields: readonly string[] | undefined): JsonColumnToEncrypt[] {
  const rule = ruleOf(table, jsonFields);
  const out: JsonColumnToEncrypt[] = [];
  if (!rule) return out;
  for (const column of rule.columns) {
    const asText = TEXT_COLUMNS.get(table)?.has(column) ?? false;
    const stored = asText ? textOf(record[column]) : record[column];
    if (stored === null || stored === undefined) continue;
    let value: unknown = stored;
    if (asText) {
      // Empty, or the whole column encrypted (a row from before its text was).
      if (!isPlain(stored)) continue;
      try {
        value = JSON.parse(stored);
      } catch {
        throw new Error(`${table}.${column} has encrypted text inside its JSON, but the value to write is not JSON`);
      }
    }
    const texts: string[] = [];
    mapUnreadableText(rule, column, value, (text) => {
      if (isPlain(text)) texts.push(text);
      return text;
    });
    if (texts.length === 0) continue;
    out.push({
      column,
      texts,
      withCiphertexts(ciphertexts) {
        if (ciphertexts.length !== texts.length) {
          throw new Error(`${table}.${column}: ${texts.length} texts to encrypt, ${ciphertexts.length} ciphertexts`);
        }
        let at = 0;
        const unreadable = mapUnreadableText(rule, column, value, (text) => (isPlain(text) ? ciphertexts[at++] : text));
        return asText ? JSON.stringify(unreadable) : unreadable;
      },
    });
  }
  return out;
}

/**
 * Whether a Prisma filter on `column` would compare encrypted text. A Json filter with a `path` to
 * listed plaintext is fine; one without compares the whole value, and so the ciphertext.
 */
export function jsonFilterReadsCiphertext(table: string, column: string, filter: unknown, jsonFields: readonly string[] | undefined): boolean {
  const rule = ruleOf(table, jsonFields);
  if (!rule?.columns.has(column)) return false;
  const path = filter && typeof filter === 'object' && 'path' in filter ? filter.path : undefined;
  return !Array.isArray(path) || !isStoredPlaintext(rule, column, path.map(String));
}
