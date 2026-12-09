import { z } from 'zod';

/**
 * What the backend may read of a record a migration importer ingests: ids, timestamps, names,
 * enums and the structure around them (the readable view of a source record), never text a
 * person wrote, which goes in `values`.
 */
export type IngestFact = null | boolean | number | string | IngestFact[] | { [key: string]: IngestFact };

/**
 * One record a parser returns. `values` are the texts the importer stores, by name; `columns`
 * names, for a value, the `table.column` it is stored in. The encryption service returns each
 * value as that column's native rows are stored (workspace-DEK ciphertext, unless the column is
 * readable for the workspace); a value whose column is not named always comes back encrypted.
 */
export type IngestRecord = {
  facts: Record<string, IngestFact>;
  values: Record<string, string>;
  columns?: Record<string, string>;
};

/**
 * A parser's records. `state`: a parser that reads a file in pieces (the encryption service
 * hands it a run of a stored file's chunks at a time) returns what the next piece needs; the
 * service keeps it encrypted between pieces, so it may hold text.
 */
export type IngestResult = { items: IngestRecord[]; state?: string };

/**
 * Turns what an importer read from its source (an egress-proxy answer, opened next to the
 * plaintext by the encryption service, or an uploaded file's text) into the records it stores.
 * `context` is plain data the backend passes (an issue key, which fields to read); `parse` must
 * be pure. It runs in the transformer, or in the backend when the migration gateway is off.
 */
export interface IngestParser<C extends z.ZodType = z.ZodType> {
  name: string;
  context: C;
  parse: (input: unknown, context: z.output<C>) => IngestResult;
}

export function defineIngestParser<C extends z.ZodType>(parser: IngestParser<C>): IngestParser<C> {
  return parser;
}

/** The longest string a fact may hold: the encryption service's `INGEST_FACT_TEXT_MAX`. */
export const INGEST_FACT_TEXT_MAX = 512;
/** How deep facts nest: a value directly in `facts` is at depth 1 (`INGEST_FACT_DEPTH_MAX`). */
export const INGEST_FACT_DEPTH_MAX = 6;
/** The most one record's facts may weigh as JSON (`INGEST_FACTS_BYTES_MAX`). */
export const INGEST_FACTS_BYTES_MAX = 64 * 1024;

const IDENTIFIER = /^[A-Za-z0-9_]{1,63}$/;

function factOk(value: unknown, depth: number): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return [...value].length <= INGEST_FACT_TEXT_MAX;
  if (depth >= INGEST_FACT_DEPTH_MAX) return false;
  if (Array.isArray(value)) return value.every(item => factOk(item, depth + 1));
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).every(item => factOk(item, depth + 1));
  return false;
}

/**
 * The rules the encryption service holds a parser's result to (`ingest_records`), checked the
 * same way here so a parser that breaks them fails in tests and with the gateway off, not only
 * in production. Throws naming the record and field, never quoting a value.
 */
export function checkIngestResult(result: unknown): IngestResult {
  const { items, state } = (result ?? {}) as { items?: unknown; state?: unknown };
  if (!Array.isArray(items)) throw new Error('items must be an array');
  if (state !== undefined && typeof state !== 'string') throw new Error('state must be a string');
  items.forEach((item, n) => {
    const { facts, values, columns } = (item ?? {}) as Record<string, unknown>;
    if (!facts || typeof facts !== 'object' || Array.isArray(facts)) throw new Error(`items[${n}].facts must be an object`);
    for (const [name, fact] of Object.entries(facts)) {
      if (!factOk(fact, 1)) {
        throw new Error(
          `items[${n}].facts.${name} must hold only ids, numbers, booleans, nulls and strings of at most ${INGEST_FACT_TEXT_MAX} characters, at most ${INGEST_FACT_DEPTH_MAX} deep`,
        );
      }
    }
    if (new TextEncoder().encode(JSON.stringify(facts)).length > INGEST_FACTS_BYTES_MAX) {
      throw new Error(`items[${n}].facts must be at most ${INGEST_FACTS_BYTES_MAX} bytes as JSON`);
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`items[${n}].values must be an object`);
    for (const [name, value] of Object.entries(values)) {
      if (typeof value !== 'string') throw new Error(`items[${n}].values.${name} must be a string`);
    }
    if (columns === undefined || columns === null) return;
    if (typeof columns !== 'object' || Array.isArray(columns)) throw new Error(`items[${n}].columns must be an object`);
    for (const [name, column] of Object.entries(columns)) {
      if (typeof column !== 'string') throw new Error(`items[${n}].columns.${name} must be a string`);
      const [table, col, ...rest] = column.split('.');
      if (rest.length > 0 || !IDENTIFIER.test(table ?? '') || !IDENTIFIER.test(col ?? '')) throw new Error(`items[${n}].columns.${name} must be table.column`);
      if (!Object.prototype.hasOwnProperty.call(values, name)) throw new Error(`items[${n}].columns.${name} names no value`);
    }
  });
  return result as IngestResult;
}

/**
 * Every ingest parser's name: the names the encryption service and the transformer accept. The
 * parsers themselves are in @xyne/transform (`INGEST_PARSERS`), which must have exactly these.
 */
export const INGEST_PARSER_NAMES = [
  'jiraIssues',
  'jiraComments',
  'jiraRichText',
  'confluencePages',
  'slackMessages',
  'slackLinks',
  'slackGroupMentions',
  'slackImportedMessage',
  'whatsappChat',
  'whatsappNames',
  'whatsappContacts',
  'whatsappImportedMessage',
] as const;

export type IngestParserName = (typeof INGEST_PARSER_NAMES)[number];

export function isIngestParserName(name: unknown): name is IngestParserName {
  return typeof name === 'string' && (INGEST_PARSER_NAMES as readonly string[]).includes(name);
}
