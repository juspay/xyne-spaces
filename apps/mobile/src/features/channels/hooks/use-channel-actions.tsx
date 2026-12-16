import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from 'react';

import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { currentChatDb } from '@/src/features/chat/v3/local/chatDb';
import { toggleStarLocal } from '@/src/features/chat/v3/local/ops/enqueue';
import { useChannelSections } from '@/src/hooks/useChannelSections';
import { stateMachineActor } from '@/src/machines/appStateMachine';
import { toggleChannelGroupCollapse } from '@/src/hooks/useChannelGroupCollapse';
import { useZero } from '@/src/hooks/useZero';
import { mutators } from '@/src/zero/mutators';
import { haptics } from '@/src/utils/haptics';

import type { ChannelGroup } from '../model/layout';

export type ChannelActions = {
  toggleStar: (channelId: string) => void;
  /** Expands or collapses a group, persisting it wherever that group keeps it. */
  toggleGroup: (group: ChannelGroup) => void;
  /** `null` takes the channel out of its section. */
  moveToSection: (channelId: string, sectionId: string | null) => void;
  /** Creates the section, then moves the channels into it. */
  createSection: (name: string, channelIds: readonly string[]) => void;
  renameSection: (sectionId: string, name: string) => void;
  /** Channels in it fall back to the Channels group; the mutator detaches them. */
  deleteSection: (sectionId: string) => void;
  /** Moves `add` into the section and `remove` out of it. */
  updateSectionChannels: (
    sectionId: string,
    add: readonly string[],
    remove: readonly string[],
  ) => void;
  existingSectionNames: readonly string[];
};

const ChannelActionsContext = createContext<ChannelActions | null>(null);

/**
 * The screen's mutations, built once.
 *
 * Provided from the screen rather than called per row: `useChannelSections`
 * runs a live query, and a list of rows each subscribing to it would run one
 * per row for the same answer.
 */
export function ChannelActionsProvider({ children }: { children: ReactNode }): ReactElement {
  const zero = useZero();
  const {
    existingNames,
    createSection: createSectionRow,
    addChannelsToSection,
    removeChannelsFromSection,
    toggleCollapse,
    renameSection: renameSectionRow,
    deleteSection: deleteSectionRow,
  } = useChannelSections();

  // Chat V3 (read once per mount): a star is a queued op, shown at once and sent when connected.
  const isV3 = useChatV3OnMount();
  const toggleStar = useCallback(
    (channelId: string) => {
      void haptics.toggleOn();
      const db = isV3 ? currentChatDb() : null;
      if (db) {
        // The second of two quick taps undoes the first, whatever the store shows yet.
        const status = stateMachineActor
          .getSnapshot()
          .context.userChannelStatuses.find(s => s.channelId === channelId);
        toggleStarLocal(db, channelId, status?.isStarred === true);
        return;
      }
      void zero.mutate(mutators.channel.toggleStarred({ channelId, updatedAt: Date.now() }));
    },
    [isV3, zero],
  );

  const toggleGroup = useCallback(
    (group: ChannelGroup) => {
      void haptics.buttonTap();
      if (group.kind === 'section') {
        toggleCollapse(group.id, group.isCollapsed);
      } else if (group.kind === 'channels') {
        toggleChannelGroupCollapse('channels');
      }
    },
    [toggleCollapse],
  );

  const moveToSection = useCallback(
    (channelId: string, sectionId: string | null) => {
      if (sectionId === null) {
        removeChannelsFromSection([channelId]);
      } else {
        addChannelsToSection([channelId], sectionId);
      }
    },
    [addChannelsToSection, removeChannelsFromSection],
  );

  const createSection = useCallback(
    (name: string, channelIds: readonly string[]) => {
      const sectionId = createSectionRow(name);
      if (channelIds.length > 0) addChannelsToSection([...channelIds], sectionId);
    },
    [addChannelsToSection, createSectionRow],
  );

  const renameSection = useCallback(
    (sectionId: string, name: string) => renameSectionRow(sectionId, name),
    [renameSectionRow],
  );

  const deleteSection = useCallback(
    (sectionId: string) => deleteSectionRow(sectionId),
    [deleteSectionRow],
  );

  const updateSectionChannels = useCallback(
    (sectionId: string, add: readonly string[], remove: readonly string[]) => {
      if (add.length > 0) addChannelsToSection([...add], sectionId);
      if (remove.length > 0) removeChannelsFromSection([...remove]);
    },
    [addChannelsToSection, removeChannelsFromSection],
  );

  const value = useMemo<ChannelActions>(
    () => ({
      toggleStar,
      toggleGroup,
      moveToSection,
      createSection,
      renameSection,
      deleteSection,
      updateSectionChannels,
      existingSectionNames: existingNames,
    }),
    [
      createSection,
      deleteSection,
      existingNames,
      moveToSection,
      renameSection,
      toggleGroup,
      toggleStar,
      updateSectionChannels,
    ],
  );

  return <ChannelActionsContext.Provider value={value}>{children}</ChannelActionsContext.Provider>;
}

export function useChannelActions(): ChannelActions {
  const value = useContext(ChannelActionsContext);
  if (value === null)
    throw new Error('useChannelActions must be used inside <ChannelActionsProvider>');
  return value;
}
