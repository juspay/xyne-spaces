import { SCHEMA_SQL, SCHEMA_VERSION } from './schema';
import { ownerIdOf } from './key';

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
};

export type ChatOwner = { userId: string; workspaceId: string };

export type ChatDb = {
  /** Synchronous read on the reader connection. */
  read(sql: string, params?: unknown[]): Row[];
  /** Runs fn inside BEGIN IMMEDIATE..COMMIT; writes are serialized. */
  write<T>(fn: (exec: Exec) => Promise<T>): Promise<T>;
  close(): void;
  opened: 'fresh' | 'existing' | 'reset';
  openMs: number;
};

export const ownerKeyOf = (owner: ChatOwner): string => ownerIdOf(owner.userId, owner.workspaceId);

export async function openChatDb(owner: ChatOwner, driver: ChatDriver): Promise<ChatDb> {
  const started = Date.now();
  const ownerId = ownerKeyOf(owner);
  const fileName = `chat-local-${ownerId}.db`;
  const key = await driver.key(ownerId, fileName);
  let opened: ChatDb['opened'] = driver.exists(fileName) ? 'existing' : 'fresh';

  let writer = driver.open(fileName, key);
  let reader: Connection;
  try {
    await writer.exec('PRAGMA journal_mode=WAL');
    await writer.exec('PRAGMA busy_timeout=1500');
    const version = Number((writer.execSync('PRAGMA user_version')[0] ?? {})['user_version'] ?? 0);
    if (version !== 0 && version !== SCHEMA_VERSION) {
      // The database is a cache; rebuild from the server.
      writer.close();
      driver.remove(fileName);
      opened = 'reset';
      writer = driver.open(fileName, key);
      await writer.exec('PRAGMA journal_mode=WAL');
      await writer.exec('PRAGMA busy_timeout=1500');
    }
    if (version !== SCHEMA_VERSION) {
      await writer.exec('BEGIN IMMEDIATE');
      for (const sql of SCHEMA_SQL) await writer.exec(sql);
      await writer.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
      await writer.exec('COMMIT');
    }

    reader = driver.open(fileName, key);
    reader.execSync('PRAGMA query_only=ON');
  } catch (error) {
    try {
      writer.close();
    } catch {
      // Already closed during a reset.
    }
    throw error;
  }

  let queue: Promise<unknown> = Promise.resolve();
  const write = <T>(fn: (exec: Exec) => Promise<T>): Promise<T> => {
    const run = async (): Promise<T> => {
      await writer.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(writer.exec);
        await writer.exec('COMMIT');
        return result;
      } catch (error) {
        await writer.exec('ROLLBACK').catch(() => undefined);
        throw error;
      }
    };
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  return {
    read: (sql, params) => reader.execSync(sql, params),
    write,
    close: () => {
      reader.close();
      writer.close();
    },
    opened,
    openMs: Date.now() - started,
  };
}
