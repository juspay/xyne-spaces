import { createHash } from 'node:crypto';
import catalogData from '@/fixtures/catalog.json';

export type UserRole = 'admin' | 'user';

export interface UserCatalogEntry {
  alias: string;
  role: UserRole;
  email: string;
  /** `secondary` logs the user into the second test workspace (cross-workspace tests). */
  workspace?: 'secondary';
}

interface UserCatalogFile {
  users: UserCatalogEntry[];
}

const userCatalog = new Map<string, UserCatalogEntry>();

for (const user of (catalogData as UserCatalogFile).users) {
  userCatalog.set(user.alias, user);
}

const FRESH_USER_ALIAS = /^user-(\d+)$/;

// A `user-<n>` alias that isn't in the catalog is a fresh user for this run: its email number is
// a 6-digit part of the run id followed by <n>, so every Gauge worker (and every retry) in a run
// maps the alias to the same user, and the next run starts from brand-new users. The test login
// creates the user on first use. The run part starts at 100000 because the backend reads the
// number with Number(), which would drop leading zeros.
function freshUserEntry(userAlias: string): UserCatalogEntry | null {
  const match = FRESH_USER_ALIAS.exec(userAlias);
  if (!match) return null;
  const runId = process.env.XYNE_RUN_ID;
  if (!runId) {
    throw new Error(
      `User "${userAlias}" is not in the catalog and XYNE_RUN_ID is not set; fresh users need a run id (run through scripts/run-gauge.ts).`
    );
  }
  const runPart = 100000 + (createHash('sha256').update(runId).digest().readUInt32BE(0) % 900000);
  return {
    alias: userAlias,
    role: 'user',
    email: `test-user-email-${runPart}${match[1].padStart(3, '0')}@xyne-test.local`,
  };
}

export function getUserCatalog(): ReadonlyMap<string, UserCatalogEntry> {
  return userCatalog;
}

export function getUserCatalogEntry(userAlias: string): UserCatalogEntry {
  const user = userCatalog.get(userAlias) ?? freshUserEntry(userAlias);
  if (!user) {
    throw new Error(
      `Unknown user alias "${userAlias}". Available users: ${[...userCatalog.keys()].join(', ')}`
    );
  }

  return user;
}

export function getUserAliases(): string[] {
  return [...userCatalog.keys()];
}
