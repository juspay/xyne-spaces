import { useEffect, useMemo } from 'react';
import { ChannelSortOrder, type ChannelSection } from '@xyne/shared';

import type { ChatDb, Exec } from '../db/open';
import { pendingOps } from '../ops/store';
import type { SidebarOpArgs } from '../ops/sidebarOps';
import { deleteIds, forget, mirrorAnswer, upsert, warn } from './known';
import {
  readChannelSections,
  readOpenStatuses,
  readUserPreference,
  type DirectoryTable,
  type PreferenceRow,
} from './store';
import { useOpsVersion, useOwnerDb, useStoredRead } from './useStored';

/**
 * The channel list's own rows: my sidebar sections and my preference row (its groups' filter and
 * sort). Each is a whole answer: live, a stored row it lacks is gone (a deleted section drops out
 * of the query) and deleted; a cached copy only fills an empty table.
 */
async function mirrorWhole(
  db: ChatDb,
  key: string,
  table: DirectoryTable,
  rows: readonly { readonly id: string }[],
  isLive: boolean,
): Promise<void> {
  await mirrorAnswer(db, { key, rows, isLive, table, live: [table] }, async (exec: Exec, batch) => {
    if (isLive) {
      const keep = new Set(rows.map(r => r.id));
      const gone = (await exec(`SELECT id FROM ${table}`))
        .map(r => String(r['id']))
        .filter(id => !keep.has(id));
      await deleteIds(exec, table, gone);
      forget(batch, table, gone);
    }
    await upsert(exec, db, batch, table, rows);
  });
}

export const mirrorSections = (
  db: ChatDb,
  sections: readonly ChannelSection[],
  isLive: boolean,
): Promise<void> => mirrorWhole(db, 'sections', 'channel_sections', sections, isLive);

export const mirrorPreference = (
  db: ChatDb,
  preference: PreferenceRow | null,
  isLive: boolean,
): Promise<void> =>
  mirrorWhole(db, 'preference', 'user_preferences', preference ? [preference] : [], isLive);

type Op<K extends SidebarOpArgs['kind']> = Extract<SidebarOpArgs, { kind: K }>;
const pendingOf = <K extends SidebarOpArgs['kind']>(db: ChatDb, kinds: readonly K[]): Op<K>[] =>
  pendingOps(db).flatMap(({ args }) =>
    (kinds as readonly string[]).includes(args.kind) ? [args as Op<K>] : [],
  );

// The sections query's order: position, then id.
const byPosition = (a: ChannelSection, b: ChannelSection): number =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1;

/**
 * The sections with my pending section ops laid over them in the order made, as the mutators
 * leave them: a create adds the section (until the server's row comes), an update sets its
 * fields, a delete takes it out. Only ever applied when reading. The same array when no op is
 * pending.
 */
export function withPendingSections(
  db: ChatDb,
  sections: readonly ChannelSection[],
): readonly ChannelSection[] {
  const ops = pendingOf(db, ['sectionCreate', 'sectionUpdate', 'sectionRemove'] as const);
  if (ops.length === 0) return sections;
  const byId = new Map(sections.map(s => [s.id, s]));
  for (const op of ops) {
    const section = byId.get(op.sectionId);
    if (op.kind === 'sectionRemove') byId.delete(op.sectionId);
    else if (op.kind === 'sectionUpdate' && section) {
      byId.set(op.sectionId, { ...section, ...op.patch, updatedAt: op.timestamp });
    } else if (op.kind === 'sectionCreate' && !section) {
      const { sectionId: id, name, position, userId, workspaceId, timestamp } = op;
      byId.set(id, {
        ...{ id, userId, workspaceId, name, position, emoji: null, isCollapsed: false },
        ...{ isDeleted: false, createdAt: timestamp, updatedAt: timestamp },
        ...{ sortOrder: null, filterMode: null },
      });
    }
  }
  return [...byId.values()].sort(byPosition);
}

/** The preference fields the channel list reads. */
export type SidebarPreference = Pick<
  PreferenceRow,
  'id' | 'channelFilterMode' | 'channelSortOrder' | 'starredFilterMode' | 'starredSortOrder'
>;

// What the mutator inserts when I have no row yet.
const NEW_PREFERENCE: SidebarPreference = {
  id: '',
  channelSortOrder: ChannelSortOrder.RECENCY,
  channelFilterMode: null,
  starredFilterMode: null,
  starredSortOrder: null,
};

/**
 * The preference with my pending group preference ops laid over it, as its mutator sets them
 * (with no row yet, the first op's id names the one it inserts). Only ever applied when reading.
 */
export function withPendingPreference(
  db: ChatDb,
  preference: SidebarPreference | null,
): SidebarPreference | null {
  let shown = preference;
  for (const op of pendingOf(db, ['groupPreference'] as const)) {
    const base = shown ?? { ...NEW_PREFERENCE, id: op.id };
    const { filterMode: f, sortOrder: o } = op;
    shown =
      op.group === 'channels'
        ? {
            ...base,
            ...(f !== undefined && { channelFilterMode: f }),
            ...(o !== undefined && { channelSortOrder: o }),
          }
        : {
            ...base,
            ...(f !== undefined && { starredFilterMode: f }),
            ...(o !== undefined && { starredSortOrder: o }),
          };
  }
  return shown;
}

type Owner = { userId: string | undefined; workspaceId: string | null | undefined };
type Answer<T> = { rows: T; isLive: boolean };
const NO_SECTIONS: readonly ChannelSection[] = [];

/**
 * The channel list's sections from SQLite, for the owner: Zero's answer (`isLive`: the server's;
 * a cached copy only fills) is written there first, shown itself until SQLite holds any, and my
 * pending section ops are laid over them. Null while off or before the owner's database opens;
 * then it subscribes to nothing.
 */
export function useStoredSections(
  enabled: boolean,
  { userId, workspaceId }: Owner,
  { rows, isLive }: Answer<readonly ChannelSection[] | undefined>,
): { sections: readonly ChannelSection[]; source: 'local' | 'zero' } | null {
  const db = useOwnerDb(enabled, userId, workspaceId);
  useEffect(() => {
    if (db && rows) mirrorSections(db, rows, isLive).catch(warn('sections write'));
  }, [db, rows, isLive]);
  const stored = useStoredRead(db, ['channel_sections'], readChannelSections, NO_SECTIONS);
  const ops = useOpsVersion(enabled);
  return useMemo(() => {
    if (!db) return null;
    const local = stored.length > 0 || !rows;
    const source = local ? ('local' as const) : ('zero' as const);
    return { sections: withPendingSections(db, local ? stored : (rows ?? NO_SECTIONS)), source };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
  }, [db, stored, rows, ops]);
}

/**
 * My preference from SQLite, for the owner: Zero's answer (`isLive`: the server's, where no row
 * means none) is written there first; the stored row, else Zero's, else `fallback`, with my
 * pending group preference ops laid over it. Undefined while off or before the owner's database
 * opens; then it subscribes to nothing.
 */
export function useStoredPreference(
  enabled: boolean,
  { userId, workspaceId }: Owner,
  { rows, isLive }: Answer<PreferenceRow | undefined>,
  fallback: SidebarPreference | undefined,
): SidebarPreference | null | undefined {
  const db = useOwnerDb(enabled, userId, workspaceId);
  useEffect(() => {
    if (!db || (!rows && !isLive)) return;
    mirrorPreference(db, rows ?? null, isLive).catch(warn('preference write'));
  }, [db, rows, isLive]);
  const stored = useStoredRead(db, ['user_preferences'], readUserPreference, null);
  const ops = useOpsVersion(enabled);
  return useMemo(
    () => (db ? withPendingPreference(db, stored ?? rows ?? fallback ?? null) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the version signals an op change
    [db, stored, rows, fallback, ops],
  );
}

const holdsChannels = (db: ChatDb): boolean => readOpenStatuses(db).length > 0;

/**
 * Whether the channel list's rows come from SQLite: the app store takes my channels from there
 * once it holds any (see InitialStateLoader). False while off, with no subscription.
 */
export function useChannelsStored(enabled: boolean, { userId, workspaceId }: Owner): boolean {
  const db = useOwnerDb(enabled, userId, workspaceId);
  return useStoredRead(db, ['channel_user_status', 'channels'], holdsChannels, false);
}
