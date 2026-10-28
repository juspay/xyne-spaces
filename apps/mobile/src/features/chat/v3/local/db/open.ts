import { migrationSteps, OPS_COLUMNS, OUTBOX_COLUMNS, SCHEMA_SQL, SCHEMA_VERSION } from './schema';
import { clearChatDbKeyCache, LostKeyError, ownerIdOf } from './key';

export type Row = Record<string, unknown>;
export type Exec = (sql: string, params?: unknown[]) => Promise<Row[]>;

export type Connection = {
  exec: Exec;
  execSync(sql: string, params?: unknown[]): Row[];
  close(): void;
};

export type ChatDriver = {
  /** Resolves the device key; throws if the file exists but the key is gone. */
  key(ownerId: string, fileName: string): Promise<string>;
  open(fileName: string, key: string): Connection;
  exists(fileName: string): boolean;
  /** Deletes the database file and its -wal and -shm files. */
  remove(fileName: string): void;
  /** Database file names (chat-local-*.db) currently on disk. */
  list(): string[];
  /** Deletes the stored key so the next open generates a fresh one. */
  removeKey(ownerId: string): Promise<void>;
};

export type ChatOwner = { userId: string; workspaceId: string };

export type ChatDb = {
  /** Synchronous read on the reader connection. */
  read(sql: string, params?: unknown[]): Row[];
  /** Runs fn inside BEGIN IMMEDIATE..COMMIT; writes are serialized. */
  write<T>(fn: (exec: Exec) => Promise<T>): Promise<T>;
  /** Gives freed pages back to the file system; queued after earlier writes. */
  vacuum(): Promise<void>;
  close(): void;
  opened: 'fresh' | 'existing' | 'migrated' | 'reset';
  openMs: number;
  /** Where the open time went. */
  phases: { keyMs: number; openMs: number; schemaMs: number };
};

export const ownerKeyOf = (owner: ChatOwner): string => ownerIdOf(owner.userId, owner.workspaceId);

export type OpenFailure = 'key' | 'lost-key' | 'cipher' | 'open' | 'schema';
// Failures that mean the file itself is unreadable. A keychain that is not available yet
// (before first unlock) is 'key' and must not cost the cache.
const UNREADABLE: readonly OpenFailure[] = ['lost-key', 'cipher', 'schema'];

export class ChatDbOpenError extends Error {
  constructor(
    readonly reason: OpenFailure,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

const step = <T>(reason: OpenFailure, fn: () => T): T => {
  try {
    return fn();
  } catch (error) {
    throw new ChatDbOpenError(reason, error);
  }
};

// Everything after the key lookup is synchronous so a busy JS thread cannot stall it.
const openWriter = (driver: ChatDriver, fileName: string, key: string): Connection => {
  const writer = step('open', () => driver.open(fileName, key));
  try {
    step('cipher', () => {
      // Only takes effect on a new file, and only before WAL writes its header; `vacuum`
      // converts an older file.
      writer.execSync('PRAGMA auto_vacuum=INCREMENTAL');
      // Reads the file, so a wrong key fails here.
      writer.execSync('PRAGMA journal_mode=WAL');
    });
    writer.execSync('PRAGMA busy_timeout=1500');
  } catch (error) {
    writer.close();
    throw error;
  }
  return writer;
};

// Runs `run` as one transaction: on failure the file is left as it was.
const inTransaction = (writer: Connection, run: () => void): void => {
  writer.execSync('BEGIN IMMEDIATE');
  try {
    run();
    writer.execSync('COMMIT');
  } catch (error) {
    writer.execSync('ROLLBACK');
    throw error;
  }
};

// Brings an older file up to date in place; false when it cannot (the file is then rebuilt).
const migrate = (writer: Connection, version: number): boolean => {
  const steps = migrationSteps(version);
  if (!steps) return false;
  try {
    inTransaction(writer, () => {
      for (const sql of steps) writer.execSync(sql);
      writer.execSync(`PRAGMA user_version=${SCHEMA_VERSION}`);
    });
    return true;
  } catch (error) {
    console.warn(`[chat-local] migration from ${version} failed, rebuilding:`, error);
    return false;
  }
};

// A database from before the outbox (or the ops) existed has none.
const readAll = (writer: Connection, table: string, columns: string): Row[] => {
  try {
    return writer.execSync(`SELECT ${columns} FROM ${table}`);
  } catch {
    return [];
  }
};

export const chatDbFileName = (ownerId: string): string => `chat-local-${ownerId}.db`;

export async function openChatDb(owner: ChatOwner, driver: ChatDriver): Promise<ChatDb> {
  const started = Date.now();
  const ownerId = ownerKeyOf(owner);
  const fileName = chatDbFileName(ownerId);
  const existed = driver.exists(fileName);
  try {
    return await openOnce(ownerId, fileName, driver, started);
  } catch (error) {
    // A wrong or lost key, or a corrupt file, leaves a cache that is only worth rebuilding.
    if (!existed || !(error instanceof ChatDbOpenError) || !UNREADABLE.includes(error.reason)) {
      throw error;
    }
    driver.remove(fileName);
    await driver.removeKey(ownerId);
    clearChatDbKeyCache();
    return { ...(await openOnce(ownerId, fileName, driver, started)), opened: 'reset' };
  }
}

async function openOnce(
  ownerId: string,
  fileName: string,
  driver: ChatDriver,
  started: number,
): Promise<ChatDb> {
  let key: string;
  try {
    key = await driver.key(ownerId, fileName);
  } catch (error) {
    throw new ChatDbOpenError(error instanceof LostKeyError ? 'lost-key' : 'key', error);
  }
  const keyDone = Date.now();
  let opened: ChatDb['opened'] = driver.exists(fileName) ? 'existing' : 'fresh';

  let writer = openWriter(driver, fileName, key);
  const writerDone = Date.now();
  let reader: Connection;
  let schemaDone: number;
  try {
    const [row] = step('cipher', () => writer.execSync('PRAGMA user_version'));
    const version = Number(row?.['user_version'] ?? 0);
    let outbox: Row[] = [];
    let ops: Row[] = [];
    if (version !== 0 && version !== SCHEMA_VERSION) {
      if (step('schema', () => migrate(writer, version))) {
        opened = 'migrated';
      } else {
        // No way up (too old, or from a newer build): the database is a cache, so rebuild it
        // from the server. Unsent messages and unconfirmed ops are not: keep them.
        outbox = readAll(writer, 'outbox', OUTBOX_COLUMNS);
        ops = readAll(writer, 'ops', OPS_COLUMNS);
        writer.close();
        driver.remove(fileName);
        opened = 'reset';
        writer = openWriter(driver, fileName, key);
      }
    }
    if (version === 0 || opened === 'reset') {
      step('schema', () =>
        inTransaction(writer, () => {
          for (const sql of SCHEMA_SQL) writer.execSync(sql);
          for (const r of outbox) {
            writer.execSync(`INSERT INTO outbox (${OUTBOX_COLUMNS}) VALUES (?,?,?,?,?)`, [
              r['messageId'],
              r['scope'],
              r['rowId'],
              r['createdAt'],
              r['json'],
            ]);
          }
          for (const r of ops) {
            writer.execSync(`INSERT INTO ops (${OPS_COLUMNS}) VALUES (?,?,?,?,?,?,?)`, [
              r['id'],
              r['scope'],
              r['rowId'],
              r['kind'],
              r['state'],
              r['createdAt'],
              r['json'],
            ]);
          }
          writer.execSync(`PRAGMA user_version=${SCHEMA_VERSION}`);
        }),
      );
    }
    schemaDone = Date.now();

    reader = step('open', () => driver.open(fileName, key));
    reader.execSync('PRAGMA query_only=ON');
  } catch (error) {
    try {
      writer.close();
    } catch {
      // Already closed during a reset.
    }
    throw error;
  }
  const done = Date.now();

  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const write = <T>(fn: (exec: Exec) => Promise<T>): Promise<T> =>
    enqueue(async () => {
      await writer.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(writer.exec);
        await writer.exec('COMMIT');
        return result;
      } catch (error) {
        await writer.exec('ROLLBACK').catch(() => undefined);
        throw error;
      }
    });
  // Outside a transaction, as SQLite requires. A file from before incremental vacuum is
  // rebuilt once by a full VACUUM, which also switches it over.
  const vacuum = (): Promise<void> =>
    enqueue(async () => {
      const [mode] = await writer.exec('PRAGMA auto_vacuum');
      if (Number(mode?.['auto_vacuum']) === 2) {
        await writer.exec('PRAGMA incremental_vacuum');
      } else {
        await writer.exec('PRAGMA auto_vacuum=INCREMENTAL');
        await writer.exec('VACUUM');
      }
      // A VACUUM goes through the WAL; shrink it back.
      await writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    });

  return {
    read: (sql, params) => reader.execSync(sql, params),
    write,
    vacuum,
    close: () => {
      reader.close();
      writer.close();
    },
    opened,
    openMs: done - started,
    phases: {
      keyMs: keyDone - started,
      openMs: writerDone - keyDone + (done - schemaDone),
      schemaMs: schemaDone - writerDone,
    },
  };
}
