import { rawQuery } from './base';
import type { Db, DbTx } from '@/database/db';

/**
 * Relocated from zero/server.ts's custom-query endpoint. The ZQL compiler emits arbitrary SQL
 * text plus positional values, so the statement can only be run unparameterised-by-Prisma; the
 * permission predicates are compiled INTO the SQL by the ZQL layer, not applied by the tenant
 * ACL extension. Text and values are passed through unchanged.
 */
export function runCompiledZqlSql(
  client: Db | DbTx,
  text: string,
  values: readonly unknown[],
): Promise<unknown> {
  return rawQuery(
    [],
    'zero custom query: ZQL compiles to arbitrary SQL text, with its permission predicates already compiled in',
    () => client.$queryRawUnsafe(text, ...values),
  );
}
