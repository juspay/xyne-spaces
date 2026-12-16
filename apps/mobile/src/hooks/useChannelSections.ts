import { useCallback, useMemo } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { useStoredSections } from '@/src/features/chat/v3/local/directory/sidebar';
import { enqueueOp, QUIET } from '@/src/features/chat/v3/local/ops/enqueue';
import type { SidebarOpArgs } from '@/src/features/chat/v3/local/ops/sidebarOps';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useZero } from '@/src/hooks/useZero';
import { queries } from '@/src/zero/queries';
import { mutators } from '@/src/zero/mutators';
import { keyBetween } from '@/src/components/chat/channel-list/section-utils';
import type { ChannelFilterMode, ChannelSortOrder, ChannelSection } from '@xyne/shared';

export type UseChannelSectionsResult = {
  sections: readonly ChannelSection[];
  updatePreference: (
    id: string,
    patch: { filterMode?: ChannelFilterMode; sortOrder?: ChannelSortOrder | null },
  ) => void;
  existingNames: string[];
  /** Chat V3: where the sections come from (null with V3 off or before its database opens). */
  source: 'local' | 'zero' | null;
  createSection: (name: string) => string;
  renameSection: (id: string, name: string, emoji?: string | null) => void;
  deleteSection: (id: string) => void;
  toggleCollapse: (id: string, isCollapsed: boolean) => void;
  addChannelsToSection: (channelIds: string[], sectionId: string) => void;
  removeChannelsFromSection: (channelIds: string[]) => void;
};

export function useChannelSections(): UseChannelSectionsResult {
  const zero = useZero();
  const [channelSections, details] = useCachedQuery(queries.userChannelSections({}));

  // Chat V3 (read once per mount): the sections are the ones stored in SQLite (Zero's answers are
  // written there), and each change is a queued op, shown at once and sent when connected.
  const isV3 = useChatV3OnMount();
  // Zero's owner: its answers are this user's in this workspace.
  const userId = zero.userID ?? '';
  const workspaceId = zero.context.workspaceId ?? '';
  const stored = useStoredSections(
    isV3,
    { userId, workspaceId },
    { rows: channelSections, isLive: details.type === 'complete' },
  );
  // True when queued (no database open: Zero's mutator, as with V3 off).
  const queued = useCallback(
    (args: SidebarOpArgs): boolean => {
      const db = isV3 ? currentChatDb() : null;
      if (db) enqueueOp(db, args, QUIET);
      return db !== null;
    },
    [isV3],
  );

  const sections = useMemo(
    () => stored?.sections ?? channelSections ?? [],
    [stored?.sections, channelSections],
  );

  const lastSectionPosition = useMemo(
    () => (sections.length > 0 ? (sections[sections.length - 1]?.position ?? null) : null),
    [sections],
  );

  const existingNames = useMemo(() => sections.map(s => s.name), [sections]);

  const createSection = useCallback(
    (name: string): string => {
      // `crypto.randomUUID` does not exist on React Native's global — the app
      // standardises on `uuid`, whose getRandomValues polyfill is already loaded.
      const id = uuidv4();
      const position = keyBetween(lastSectionPosition, null);
      const timestamp = Date.now();
      const args = { sectionId: id, name: name.trim(), position, timestamp, userId, workspaceId };
      if (queued({ kind: 'sectionCreate', ...args })) return id;
      void zero.mutate(
        mutators.channelSection.create({
          id,
          name: name.trim(),
          emoji: null,
          position,
          timestamp,
        }),
      );
      return id;
    },
    [zero, lastSectionPosition, queued, userId, workspaceId],
  );

  const renameSection = useCallback(
    (id: string, name: string, emoji?: string | null): void => {
      const patch = { name: name.trim(), ...(emoji !== undefined ? { emoji: emoji || null } : {}) };
      if (queued({ kind: 'sectionUpdate', sectionId: id, patch, timestamp: Date.now() })) return;
      void zero.mutate(
        mutators.channelSection.update({
          id,
          name: name.trim(),
          ...(emoji !== undefined ? { emoji: emoji || null } : {}),
          timestamp: Date.now(),
        }),
      );
    },
    [zero, queued],
  );

  const deleteSection = useCallback(
    (id: string): void => {
      if (queued({ kind: 'sectionRemove', sectionId: id, timestamp: Date.now() })) return;
      void zero.mutate(mutators.channelSection.remove({ id, timestamp: Date.now() }));
    },
    [zero, queued],
  );

  const toggleCollapse = useCallback(
    (id: string, isCollapsed: boolean): void => {
      const patch = { isCollapsed: !isCollapsed };
      if (queued({ kind: 'sectionUpdate', sectionId: id, patch, timestamp: Date.now() })) return;
      void zero.mutate(
        mutators.channelSection.update({
          id,
          isCollapsed: !isCollapsed,
          timestamp: Date.now(),
        }),
      );
    },
    [zero, queued],
  );

  const addChannelsToSection = useCallback(
    (channelIds: string[], sectionId: string): void => {
      const timestamp = Date.now();
      let prevKey: string | null = null;
      for (const channelId of channelIds) {
        const position = keyBetween(prevKey, null);
        prevKey = position;
        if (queued({ kind: 'move', channelId, sectionId, position, timestamp })) continue;
        void zero.mutate(
          mutators.channel.moveToSection({
            channelId,
            sectionId,
            position,
            timestamp,
          }),
        );
      }
    },
    [zero, queued],
  );

  const removeChannelsFromSection = useCallback(
    (channelIds: string[]): void => {
      const timestamp = Date.now();
      for (const channelId of channelIds) {
        const position = keyBetween(null, null);
        if (queued({ kind: 'move', channelId, sectionId: null, position, timestamp })) continue;
        void zero.mutate(
          mutators.channel.moveToSection({
            channelId,
            sectionId: null,
            position,
            timestamp,
          }),
        );
      }
    },
    [zero, queued],
  );

  const updatePreference = useCallback(
    (
      id: string,
      patch: { filterMode?: ChannelFilterMode; sortOrder?: ChannelSortOrder | null },
    ) => {
      if (queued({ kind: 'sectionUpdate', sectionId: id, patch, timestamp: Date.now() })) return;
      void zero.mutate(mutators.channelSection.update({ id, ...patch, timestamp: Date.now() }));
    },
    [zero, queued],
  );

  return {
    updatePreference,
    sections,
    existingNames,
    source: stored?.source ?? null,
    createSection,
    renameSection,
    deleteSection,
    toggleCollapse,
    addChannelsToSection,
    removeChannelsFromSection,
  };
}

export type { ChannelSection };
