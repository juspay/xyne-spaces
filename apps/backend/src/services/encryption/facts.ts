import { isCiphertextValue } from '@xyne/shared';
import { runExtractorsOn } from '@xyne/transform';
import { AnyUnreadable, decodePlaintext, encodePlaintext, openForEncryptionService } from '@xyne/spec';
import type { DerivedSpec, ExtractorName, FieldFacts, KindValue, UnreadableKind } from '@xyne/spec';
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
 * deriveRowFacts for any unreadable columns, by the kind of each (`name`, the table or model, is
 * for errors and metrics). A row's value may be the stored value or an `Unreadable` holding it (a
 * row read through `db`, see database/readFacts.ts); either way it goes to the extractors as
 * stored, plaintext encoded by its kind.
 */
export async function deriveFactsFor(
  table: string,
  kinds: Readonly<Record<string, UnreadableKind>>,
  rows: unknown[],
  spec: Record<string, DerivedSpec | undefined>,
  workspaceId: string,
): Promise<Record<string, FieldFacts>[]> {
  const wanted: [string, UnreadableKind, ExtractorName[]][] = [];
  for (const [column, derived] of Object.entries(spec)) {
    const kind = kinds[column];
    if (!kind) throw new Error(`tx.read: ${table}.${column} is not an unreadable column`);
    const names = Object.values(derived ?? {}).flatMap(d => (d ? [d.name] : []));
    if (names.length > 0) wanted.push([column, kind, names]);
  }

  // Each value as text: ciphertext as stored, plaintext encoded by its column's kind.
  const items: { row: number; column: string; value: string; derive: ExtractorName[] }[] = [];
  rows.forEach((row, index) => {
    for (const [column, kind, names] of wanted) {
      const stored = (row as Record<string, unknown>)[column];
      if (stored === undefined || stored === null) continue;
      const value =
        stored instanceof AnyUnreadable
          ? openForEncryptionService(stored)
          : isCiphertextValue(stored)
            ? stored
            : encodePlaintext(kind, stored as KindValue[typeof kind]);
      items.push({ row: index, column, value, derive: names });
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
        return runExtractorsOn(decodePlaintext(value), derive);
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
