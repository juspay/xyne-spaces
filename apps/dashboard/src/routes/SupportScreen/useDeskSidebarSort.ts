import { useCallback, useState } from 'react';
import { ChannelType } from '@xyne/shared';

/** How the Desks sidebar orders desks inside its Starred / Joined / Not joined sections. */
export type DeskSidebarSort = 'name' | 'type';

const SORT_KEY = 'xyne:desk-sidebar-sort';

/**
 * Desk types in the order the "Desk type" sort lists them: alphabetical by the badge each
 * type wears in the sidebar (App, Call, Channels, Mailbox, Slack, Social).
 */
const TYPE_RANK: ReadonlyMap<string, number> = new Map(
  [
    ChannelType.APP,
    ChannelType.CALL,
    ChannelType.CHANNELS,
    ChannelType.EMAIL,
    ChannelType.SLACK,
    ChannelType.SOCIAL_MEDIA,
  ].map((type, rank) => [type, rank]),
);
/** Any other type wears the "Mailbox" badge, so it sorts with the mailboxes. */
const MAILBOX_RANK = TYPE_RANK.get(ChannelType.EMAIL) ?? 0;

const typeRank = (type: string | null | undefined): number => {
  const rank = type ? TYPE_RANK.get(type) : undefined;
  return rank ?? MAILBOX_RANK;
};

/**
 * Desks grouped by type. The sort is stable, so within a type they keep the order they
 * came in, which from `useEmailChannels` is by name.
 */
export const sortDesksByType = <T extends { type: string | null | undefined }>(
  desks: readonly T[],
): T[] => [...desks].sort((a, b) => typeRank(a.type) - typeRank(b.type));

const readSort = (): DeskSidebarSort => {
  try {
    return localStorage.getItem(SORT_KEY) === 'type' ? 'type' : 'name';
  } catch {
    return 'name';
  }
};

/** The sidebar's sort choice, saved per browser. Defaults to by name. */
export const useDeskSidebarSort = (): [DeskSidebarSort, (next: DeskSidebarSort) => void] => {
  const [sort, setSortState] = useState<DeskSidebarSort>(readSort);
  const setSort = useCallback((next: DeskSidebarSort): void => {
    setSortState(next);
    try {
      localStorage.setItem(SORT_KEY, next);
    } catch {
      /* ignore quota / private mode */
    }
  }, []);
  return [sort, setSort];
};
