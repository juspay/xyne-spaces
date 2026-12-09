import { isCiphertextValue } from '@xyne/shared';
import { runExtractors } from '@xyne/transform';
import { UnreadableString, openForEncryptionService } from '@xyne/spec';
import type { DerivedSpec, ExtractorName, FieldFacts } from '@xyne/spec';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { activeMutatorName, recordFactsDerived, recordFactsError } from '@/zero/zeroMetrics';
import { recordApiFactsDerived, recordApiFactsError } from '@/services/otel/apiMetrics';
import { getEncryptionProvider } from './provider';

/**
 * Facts from values: the one place the backend gets them. With client encryption on, the
 * encryption service derives them (a value may be workspace-DEK ciphertext); off, @xyne/transform
 * extracts them here from the plaintext. Zero's tx.read (zero/unreadableTransaction.ts) and
 * database/readFacts.ts call deriveFactsFor; request bodies use deriveFactsFromPlaintext.
 */
export { deriveFactsFromPlaintext } from '@xyne/transform';

/** Logs that a read got its derived facts and where they came from. */
type FactsSource = 'local' | 'encryption-service';

function logDerivedFacts(table: string, source: FactsSource): void {
  logger.info(`[unreadableTransaction] ${table}: derived facts extracted via ${source}`);
}

/**
 * deriveRowFacts for any list of unreadable columns (`name`, the table or model, is for errors and
 * metrics). A row's value may be the stored string or an `UnreadableString` holding it (a row read
 * through `db`, see database/readFacts.ts); either way it goes to the extractors as stored.
 */
export async function deriveFactsFor(
  table: string,
  columns: readonly string[] | ReadonlySet<string>,
  rows: unknown[],
  spec: Record<string, DerivedSpec | undefined>,
  workspaceId: string,
): Promise<Record<string, FieldFacts>[]> {
  const isUnreadable = (column: string) => (Array.isArray(columns) ? columns.includes(column) : (columns as ReadonlySet<string>).has(column));
  const wanted: [string, ExtractorName[]][] = [];
  for (const [column, derived] of Object.entries(spec)) {
    if (!isUnreadable(column)) throw new Error(`tx.read: ${table}.${column} is not an unreadable column`);
    const names = Object.values(derived ?? {}).flatMap(d => (d ? [d.name] : []));
    if (names.length > 0) wanted.push([column, names]);
  }

  const items: { row: number; column: string; value: string; derive: ExtractorName[] }[] = [];
  rows.forEach((row, index) => {
    for (const [column, names] of wanted) {
      const stored = (row as Record<string, unknown>)[column];
      const value = stored instanceof UnreadableString ? openForEncryptionService(stored) : stored;
      if (typeof value === 'string') items.push({ row: index, column, value, derive: names });
    }
  });

  const facts: Record<string, FieldFacts>[] = rows.map(() => ({}));
  if (items.length === 0) return facts;

  let results: FieldFacts[];
  const source: FactsSource = config.enc.apiClientEncryptionEnabled ? 'encryption-service' : 'local';
  const metricSource = source === 'local' ? 'local' : 'enc-rust';
  try {
    if (source === 'encryption-service') {
      results = await getEncryptionProvider().deriveFacts({
        items: items.map(({ value, derive }) => ({ value, derive })),
        entityId: workspaceId,
        entityType: 'WORKSPACE',
      });
      if (results.length !== items.length) {
        throw new Error('tx.read: the encryption service returned facts for a different number of values');
      }
    } else {
      results = items.map(({ column, value, derive }) => {
        if (isCiphertextValue(value)) throw new Error(`tx.read: ${table}.${column} is ciphertext and client encryption is off`);
        return runExtractors(value, derive);
      });
    }
  } catch (error) {
    // Counted with the mutator inside one (Zero tx.read), with the route otherwise (readFacts).
    if (activeMutatorName()) recordFactsError({ side: 'db_read', source: metricSource });
    else recordApiFactsError({ side: 'db_read', source: metricSource });
    throw error;
  }
  logDerivedFacts(table, source);

  items.forEach(({ row, column }, index) => {
    facts[row][column] = results[index];
  });
  const derivedColumns = items.map(({ column }) => column);
  if (activeMutatorName()) recordFactsDerived({ side: 'db_read', source: metricSource, table, columns: derivedColumns });
  else recordApiFactsDerived({ side: 'db_read', source: metricSource, table, columns: derivedColumns });
  return facts;
}
