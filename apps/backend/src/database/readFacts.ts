/**
 * Facts from sealed columns of rows read through `db`, as `tx.read` gives them to Zero mutators:
 * the code decides on the facts, never on the text.
 *
 *   const message = await db.message.findUnique({ where: { messageId } });
 *   const [facts] = await readFacts('Message', [message], { content: { userIds: derive.userIds } }, workspaceId);
 *   facts.content?.userIds   // string[]
 *
 * With client encryption on, one encryption-service call derives every fact asked for (the values
 * may be workspace-DEK ciphertext); off, they are extracted here (deriveFactsFor).
 */
import type { DerivedSpec, FieldDerived, UnreadableKind } from '@xyne/spec';
import { deriveFactsFor } from '@/services/encryption/facts';
import { type SealedColumn, type SealedModel, sealedColumnsOf } from './sealedColumns';

/** Per sealed column of model `M`, the facts asked for, as a contract's `sourceToDerived` lists them. */
export type ReadFactsSpec<M extends SealedModel> = { readonly [C in SealedColumn<M>]?: DerivedSpec };

/** The facts of one row: per column asked for, absent when the row's value is null. */
export type RowFacts<S> = { [C in keyof S]?: FieldDerived<S, C> };

/** The facts `spec` asks for, one entry per row of `rows` (a row may be null: its facts are empty). */
export async function readFacts<M extends SealedModel, const S extends ReadFactsSpec<M>>(
  model: M,
  rows: readonly (object | null | undefined)[],
  spec: S & { readonly [K in Exclude<keyof S, SealedColumn<M>>]: never },
  workspaceId: string,
): Promise<RowFacts<S>[]> {
  const facts = await deriveFactsFor(
    model,
    // Sealed Prisma columns hold text.
    Object.fromEntries([...sealedColumnsOf(model)].map((column): [string, UnreadableKind] => [column, 'string'])),
    rows.map((row) => row ?? {}),
    spec as Record<string, DerivedSpec | undefined>,
    workspaceId,
  );
  return facts as RowFacts<S>[];
}

/** readFacts for one row. */
export async function readRowFacts<M extends SealedModel, const S extends ReadFactsSpec<M>>(
  model: M,
  row: object | null | undefined,
  spec: S & { readonly [K in Exclude<keyof S, SealedColumn<M>>]: never },
  workspaceId: string,
): Promise<RowFacts<S>> {
  const [facts] = await readFacts(model, [row], spec, workspaceId);
  return facts;
}
