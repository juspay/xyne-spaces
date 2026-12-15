import type { ChatDb, Exec } from './db/open';
import { activitiesTrimmed, trimActivitiesIn } from './directory/activities';
import { notifyScope } from './scope';

/**
 * Rows kept per channel; older ones are fetched again on scroll (Signal's length limit). A thread
 * is loaded whole, root first, so it is never cut, only dropped whole past MAX_ROWS.
 */
export const ROWS_PER_SCOPE = 2000;
/** Rows kept in all; past it the least recently active chats go whole (Telegram's cache limit). */
export const MAX_ROWS = 50_000;
/** What a trim past MAX_ROWS leaves, so the next starts do not trim again at once. */
export const TARGET_ROWS = 40_000;

export type TrimResult = { scopes: number; rows: number };

/** A chat being trimmed was opened; the trim rolled back and runs again at the next start. */
export class TrimInterrupted extends Error {
  constructor() {
    super('A chat being trimmed was opened');
  }
}

/** The database file's size in bytes (its WAL left out). */
export const fileBytes = (db: ChatDb): number => {
  const pragma = (name: string): number => Number(db.read(`PRAGMA ${name}`)[0]?.[name] ?? 0);
  return pragma('page_count') * pragma('page_size');
};

const count = async (exec: Exec, scope: string): Promise<number> =>
  Number((await exec('SELECT COUNT(*) AS n FROM items WHERE scope=?', [scope]))[0]?.['n'] ?? 0);

// Drops rows older than `cutoff` and cuts the scope's spans there, so the trimmed stretch
// reads as a gap (fetched again on scroll), never as confirmed history.
async function trimBelow(exec: Exec, scope: string, cutoff: number): Promise<void> {
  await exec('DELETE FROM items WHERE scope=? AND createdAt<?', [scope, cutoff]);
  await exec('DELETE FROM ranges WHERE scope=? AND toAt<?', [scope, cutoff]);
  await exec('UPDATE ranges SET fromAt=? WHERE scope=? AND fromAt<?', [cutoff, scope, cutoff]);
}

async function dropScope(exec: Exec, scope: string): Promise<void> {
  await exec('DELETE FROM items WHERE scope=?', [scope]);
  await exec('DELETE FROM ranges WHERE scope=?', [scope]);
}

/**
 * Keeps the stored chats (and activities, see `trimActivitiesIn`) within the limits. The database is a cache of the server, so trimmed
 * rows only cost a fetch when scrolled to again. Unsent messages (outbox) are never touched, and
 * neither is a chat on screen (`isOpen`): if one opens before the trim commits, it rolls back.
 */
export async function trimChatDb(
  db: ChatDb,
  isOpen: (scope: string) => boolean,
): Promise<TrimResult> {
  const trimmed = await db.write(async exec => {
    const touched = new Map<string, number>();
    // Least recently active first.
    const scopes = (
      await exec(
        'SELECT scope, COUNT(*) AS n FROM items GROUP BY scope ORDER BY MAX(createdAt) ASC, scope ASC',
      )
    ).map(r => ({ scope: String(r['scope']), n: Number(r['n']) }));

    for (const s of scopes) {
      if (!s.scope.startsWith('c:') || s.n <= ROWS_PER_SCOPE || isOpen(s.scope)) continue;
      // The oldest kept row; rows sharing its time stay too, so no span ever hides a hole.
      const [edge] = await exec(
        'SELECT createdAt FROM items WHERE scope=? ORDER BY createdAt DESC, id DESC LIMIT 1 OFFSET ?',
        [s.scope, ROWS_PER_SCOPE - 1],
      );
      await trimBelow(exec, s.scope, Number(edge?.['createdAt']));
      const left = await count(exec, s.scope);
      touched.set(s.scope, s.n - left);
      s.n = left;
    }

    let total = scopes.reduce((sum, s) => sum + s.n, 0);
    if (total > MAX_ROWS) {
      for (const s of scopes) {
        if (total <= TARGET_ROWS) break;
        if (isOpen(s.scope)) continue;
        await dropScope(exec, s.scope);
        touched.set(s.scope, (touched.get(s.scope) ?? 0) + s.n);
        total -= s.n;
      }
    }

    if ([...touched.keys()].some(isOpen)) throw new TrimInterrupted();
    return { touched, activities: await trimActivitiesIn(exec) };
  });

  activitiesTrimmed(db, trimmed.activities);
  const rows =
    [...trimmed.touched.values()].reduce((sum, n) => sum + n, 0) + trimmed.activities.length;
  if (rows > 0) {
    trimmed.touched.forEach((_, scope) => notifyScope(scope));
    await db.vacuum();
  }
  return { scopes: trimmed.touched.size, rows };
}
