import { rawQuery } from './base';
import type { Db, DbTx } from '@/database/db';

/**
 * The name of the raw-query method on a Prisma client, so callers can express "this client must
 * be able to run a raw query" in a type WITHOUT spelling the guarded identifier outside this
 * folder. See scripts/validate-no-acl-bypass.sh.
 */
export type RawQueryMethod = '$queryRaw';

/** A client that can take a `FOR UPDATE` row lock: either a transaction client or the root one. */
export type RawCapableClient = Pick<Db, RawQueryMethod> | DbTx;

/**
 * Locks one ticket row (`FOR UPDATE`) until the surrounding transaction ends, so a concurrent writer
 * waits instead of being overwritten by a decision made on stale values. Returns only 1 (locked) or
 * 0 (no such ticket): the caller reads the columns it needs with a plain query after the lock.
 */
export async function lockTicketRow(tx: DbTx, ticketId: string): Promise<0 | 1> {
  const rows = await rawQuery(
    ['Ticket'],
    'ticket row lock: FOR UPDATE so a concurrent write cannot be overwritten; returns 0/1 only',
    () => tx.$queryRaw<Array<{ locked: number }>>`
        SELECT 1 AS "locked"
        FROM "tickets"
        WHERE "id" = ${ticketId}
        FOR UPDATE
      `,
  );
  return rows.length > 0 ? 1 : 0;
}

/**
 * Relocated from sdlc/vcs/SdlcVcsCredentialStore's `lock`: takes a `FOR UPDATE` lock on one
 * external_sources row so concurrent credential saves serialize. SQL unchanged.
 */
export async function lockExternalSourceRow(
  client: RawCapableClient,
  credentialId: string,
): Promise<void> {
  await rawQuery(
    ['ExternalSource'],
    'sdlc vcs credentials: FOR UPDATE row lock so concurrent credential saves serialize',
    () => client.$queryRaw<Array<{ locked: number }>>`SELECT 1 AS "locked" FROM "workflow"."external_sources" WHERE "id" = ${credentialId} FOR UPDATE`,
  );
}


/** Zero's server transaction handle: a raw pg connection, outside Prisma. */
export type ZeroDbTransaction = {
  query: (sql: string, params: unknown[]) => Promise<Iterable<unknown>> | Iterable<unknown>;
};

/**
 * Relocated from zero/mutators.ts `canvas.update`: locks one canvas row (`FOR UPDATE`) on Zero's own
 * transaction until it ends, so a content save's rev check and its write see the same content and
 * a concurrent save waits instead of overwriting it. Returns only 1 (locked) or 0 (no such canvas).
 */
export async function lockCanvasRow(dbTransaction: ZeroDbTransaction, canvasId: string): Promise<0 | 1> {
  const locked = await rawQuery(
    ['Canvas'],
    'canvas content save: FOR UPDATE so the rev check and the write see the same content; returns 0/1 only',
    async () =>
      [...(await dbTransaction.query('SELECT 1 AS "locked" FROM "canvases" WHERE "id" = $1 FOR UPDATE', [canvasId]))]
        .length,
  );
  return locked > 0 ? 1 : 0;
}
