import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import {
  ListLine,
  ListLineDetail,
} from '@/src/features/conversation/components/channel-lists/list-line';
import { OverlappingAvatars } from '@/src/features/conversation/components/overlapping-avatars';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import type { SearchNavigation } from '@/src/features/global-search/hooks/use-search-navigation';
import type { SearchPersonItem } from '@/src/features/global-search/types';
import { HashGlyph, LockGlyph, PeopleGlyph, SearchGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import type { DeviceChannel, DeviceGroup, DeviceResults } from '../hooks/use-device-search';

const FACE_SIZE = 40;
const GROUP_FACE_SIZE = 28;
const GROUP_FACE_OVERLAP = 8;
const TILE_ICON_SIZE = 20;
/** How many of each the All tab shows before "See all". */
const ALL_LIMIT = 3;

type Row =
  | { kind: 'header'; key: string; title: string; seeAll: boolean }
  | { kind: 'person'; key: string; person: SearchPersonItem }
  | { kind: 'channel'; key: string; channel: DeviceChannel }
  | { kind: 'group'; key: string; group: DeviceGroup };

type DeviceResultsListProps = {
  results: DeviceResults;
  query: string;
  /** All shows a few of each with "See all"; People shows them in full. */
  mode: 'all' | 'people';
  contentTop: number;
  navigation: SearchNavigation;
  onSeeAll: () => void;
};

function toRows(results: DeviceResults, mode: 'all' | 'people'): Row[] {
  const rows: Row[] = [];
  const cap = <T,>(items: readonly T[]): readonly T[] =>
    mode === 'all' ? items.slice(0, ALL_LIMIT) : items;
  const section = <T,>(title: string, items: readonly T[], toRow: (item: T) => Row): void => {
    if (items.length === 0) return;
    rows.push({
      kind: 'header',
      key: `header:${title}`,
      title,
      seeAll: mode === 'all' && items.length > ALL_LIMIT,
    });
    for (const item of cap(items)) rows.push(toRow(item));
  };
  section('People', results.people, person => ({
    kind: 'person',
    key: `person:${person.id}`,
    person,
  }));
  section('Channels', results.channels, channel => ({
    kind: 'channel',
    key: `channel:${channel.id}`,
    channel,
  }));
  section('Groups', results.groups, group => ({
    kind: 'group',
    key: `group:${group.id}`,
    group,
  }));
  return rows;
}

/**
 * People, channels and group chats found on the device, in sections. The
 * list scrolls under the floating top row and tabs, and back to the top when
 * the mode changes.
 */
export function DeviceResultsList({
  results,
  query,
  mode,
  contentTop,
  navigation,
  onSeeAll,
}: DeviceResultsListProps): ReactElement {
  const { bottom } = useSafeAreaInsets();
  const listRef = useRef<LegendListRef>(null);
  const rows = useMemo(() => toRows(results, mode), [mode, results]);

  // A new tab starts at the top.
  useEffect(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [mode]);

  const { openPerson, openChannel, openGroupDm } = navigation;
  const renderItem = useCallback(
    ({ item }: { item: Row }): ReactElement => {
      switch (item.kind) {
        case 'header':
          return <SectionHeader title={item.title} {...(item.seeAll ? { onSeeAll } : {})} />;
        case 'person':
          return <PersonRow person={item.person} onOpen={openPerson} />;
        case 'channel':
          return <ChannelRow channel={item.channel} onOpen={openChannel} />;
        case 'group':
          return <GroupRow group={item.group} onOpen={openGroupDm} />;
      }
    },
    [onSeeAll, openChannel, openGroupDm, openPerson],
  );

  const empty =
    query.trim() === '' ? null : (
      <ListEmpty
        icon={SearchGlyph}
        title='No results'
        body={`Nothing on this device matches "${query.trim()}".`}
      />
    );

  return (
    <LegendList
      ref={listRef}
      data={rows}
      renderItem={renderItem}
      keyExtractor={rowKey}
      getItemType={rowType}
      estimatedItemSize={64}
      recycleItems
      keyboardDismissMode='on-drag'
      keyboardShouldPersistTaps='handled'
      showsVerticalScrollIndicator={false}
      ListEmptyComponent={empty}
      style={styles.fill}
      contentContainerStyle={{ paddingTop: contentTop, paddingBottom: bottom + 24 }}
    />
  );
}

function rowKey(row: Row): string {
  return row.key;
}

function rowType(row: Row): string {
  return row.kind;
}

function SectionHeader({
  title,
  onSeeAll,
}: {
  title: string;
  onSeeAll?: () => void;
}): ReactElement {
  return (
    <View style={styles.header} className='bg-spaces-surface'>
      <Text className='text-[14px] font-medium text-spaces-muted'>{title}</Text>
      {onSeeAll ? (
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={`See all ${title.toLowerCase()}`}
          hitSlop={8}
          onPress={() => {
            void haptics.selection();
            onSeeAll();
          }}
        >
          <Text className='text-[14px] text-spaces-read-more'>See all</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const PersonRow = memo(function PersonRow({
  person,
  onOpen,
}: {
  person: SearchPersonItem;
  onOpen: (person: SearchPersonItem) => void;
}): ReactElement {
  return (
    <ListLine
      leading={<PersonFace userId={person.id} size={FACE_SIZE} radius={FACE_SIZE / 2} />}
      title={person.title}
      onPress={() => onOpen(person)}
    >
      {person.subtitle ? <ListLineDetail>{person.subtitle}</ListLineDetail> : null}
    </ListLine>
  );
});

const ChannelRow = memo(function ChannelRow({
  channel,
  onOpen,
}: {
  channel: DeviceChannel;
  onOpen: (channel: { id: string; title: string; name: string }) => void;
}): ReactElement {
  const surface = useCSSVariable(cssVar('surface')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const Glyph = channel.isPrivate ? LockGlyph : HashGlyph;
  return (
    <ListLine
      leading={
        <View style={[styles.tile, { backgroundColor: surface }]}>
          <Glyph size={TILE_ICON_SIZE} color={foreground} />
        </View>
      }
      title={channel.name}
      onPress={() => onOpen({ id: channel.id, title: `#${channel.name}`, name: channel.name })}
      {...(channel.unreadCount > 0
        ? { trailing: <UnreadBadge count={channel.unreadCount} /> }
        : {})}
    >
      <ListLineDetail>{channel.isPrivate ? 'Private channel' : 'Channel'}</ListLineDetail>
    </ListLine>
  );
});

const GroupRow = memo(function GroupRow({
  group,
  onOpen,
}: {
  group: DeviceGroup;
  onOpen: (group: DeviceGroup) => void;
}): ReactElement {
  const surface = useCSSVariable(cssVar('surface')) as string;
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  return (
    <ListLine
      leading={
        group.avatarUserIds.length > 0 ? (
          <OverlappingAvatars
            userIds={group.avatarUserIds.slice(0, 2)}
            size={GROUP_FACE_SIZE}
            overlap={GROUP_FACE_OVERLAP}
          />
        ) : (
          <View style={[styles.tile, { backgroundColor: surface }]}>
            <PeopleGlyph size={TILE_ICON_SIZE} color={foreground} />
          </View>
        )
      }
      title={group.title}
      onPress={() => onOpen(group)}
    >
      <ListLineDetail>Group</ListLineDetail>
    </ListLine>
  );
});

function UnreadBadge({ count }: { count: number }): ReactElement {
  return (
    <View className='min-w-[22px] items-center rounded-full bg-spaces-accent px-1.5 py-0.5'>
      <Text className='text-[12px] font-semibold text-spaces-accent-foreground'>
        {count > 99 ? '99+' : count}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 6,
  },
  tile: {
    width: FACE_SIZE,
    height: FACE_SIZE,
    borderRadius: FACE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
