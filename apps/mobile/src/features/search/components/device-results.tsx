import { LegendList } from '@legendapp/list/react-native';
import { memo, useCallback, useMemo, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import type { SearchNavigation } from '@/src/features/global-search/hooks/use-search-navigation';
import type { SearchGroupDmItem, SearchPersonItem } from '@/src/features/global-search/types';
import { Avatar } from '@/src/ui';
import { HashGlyph, LockGlyph } from '@/src/ui/icons';
import { DM_BADGE_PADDING_X, DM_BADGE_SIZE } from '@/src/features/dms/constants';

import type { DeviceChannel, DeviceResults } from '../hooks/use-device-search';

import { LineDetail, SEARCH_LINE, SearchLine } from './search-line';

const FACE_SIZE = SEARCH_LINE.picture;
const TILE_ICON_SIZE = 24;

type Row =
  | { kind: 'person'; key: string; person: SearchPersonItem }
  | { kind: 'group'; key: string; group: SearchGroupDmItem }
  | { kind: 'channel'; key: string; channel: DeviceChannel };

export type DeviceResultsMode = 'people' | 'channels';

type DeviceResultsListProps = {
  results: DeviceResults;
  query: string;
  mode: DeviceResultsMode;
  contentTop: number;
  navigation: SearchNavigation;
};

function toRows(results: DeviceResults, mode: DeviceResultsMode): Row[] {
  return mode === 'people'
    ? [
        ...results.people.map((person): Row => ({
          kind: 'person',
          key: `person:${person.id}`,
          person,
        })),
        ...results.groupDms.map((group): Row => ({
          kind: 'group',
          key: `group:${group.id}`,
          group,
        })),
      ]
    : results.channels.map(channel => ({ kind: 'channel', key: `channel:${channel.id}`, channel }));
}

/**
 * People and their groups, or channels, found on the device: everyone, or every channel, until
 * something is typed. The list scrolls under the floating top row and tabs.
 */
export function DeviceResultsList({
  results,
  query,
  mode,
  contentTop,
  navigation,
}: DeviceResultsListProps): ReactElement {
  const { bottom } = useSafeAreaInsets();
  const rows = useMemo(() => toRows(results, mode), [mode, results]);

  const { openPerson, openGroupDm, openChannel } = navigation;
  const renderItem = useCallback(
    ({ item }: { item: Row }): ReactElement =>
      item.kind === 'person' ? (
        <PersonRow person={item.person} onOpen={openPerson} />
      ) : item.kind === 'group' ? (
        <GroupRow group={item.group} onOpen={openGroupDm} />
      ) : (
        <ChannelRow channel={item.channel} onOpen={openChannel} />
      ),
    [openChannel, openGroupDm, openPerson],
  );

  const empty =
    query.trim() === '' ? null : (
      <ListEmpty
        illustration='searchNone'
        title={mode === 'people' ? 'No people or groups' : 'No channels'}
        body={`Nothing on this device matches "${query.trim()}".`}
      />
    );

  return (
    <LegendList
      data={rows}
      renderItem={renderItem}
      keyExtractor={rowKey}
      getItemType={rowType}
      estimatedItemSize={SEARCH_LINE.minHeight}
      recycleItems
      keyboardDismissMode='on-drag'
      keyboardShouldPersistTaps='handled'
      showsVerticalScrollIndicator={false}
      ListEmptyComponent={empty}
      style={styles.fill}
      contentContainerStyle={[
        { paddingTop: contentTop, paddingBottom: bottom + 24 },
        rows.length === 0 && styles.grow,
      ]}
    />
  );
}

function rowKey(row: Row): string {
  return row.key;
}

function rowType(row: Row): string {
  return row.kind;
}

const PersonRow = memo(function PersonRow({
  person,
  onOpen,
}: {
  person: SearchPersonItem;
  onOpen: (person: SearchPersonItem) => void;
}): ReactElement {
  return (
    <SearchLine
      picture={<PersonFace userId={person.id} size={FACE_SIZE} radius={FACE_SIZE / 2} />}
      title={person.title}
      onPress={() => onOpen(person)}
    >
      {person.subtitle ? <LineDetail>{person.subtitle}</LineDetail> : null}
    </SearchLine>
  );
});

const GroupRow = memo(function GroupRow({
  group,
  onOpen,
}: {
  group: SearchGroupDmItem;
  onOpen: (group: SearchGroupDmItem) => void;
}): ReactElement {
  return (
    <SearchLine
      picture={
        <Avatar
          userIds={group.avatarUserIds}
          memberCount={group.avatarUserIds.length + 1}
          size={FACE_SIZE}
        />
      }
      title={group.title}
      onPress={() => onOpen(group)}
    >
      <LineDetail>Group</LineDetail>
    </SearchLine>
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
    <SearchLine
      picture={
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
      <LineDetail>{channel.isPrivate ? 'Private channel' : 'Channel'}</LineDetail>
    </SearchLine>
  );
});

/** The DM list's unread badge, so a channel's count reads the same here. */
const BADGE_STYLE = {
  minWidth: DM_BADGE_SIZE,
  height: DM_BADGE_SIZE,
  paddingHorizontal: DM_BADGE_PADDING_X,
} as const;

function UnreadBadge({ count }: { count: number }): ReactElement {
  return (
    <View className='items-center justify-center rounded-full bg-spaces-accent' style={BADGE_STYLE}>
      <Text className='text-body-xs font-spaces-semibold text-spaces-accent-foreground'>
        {count > 99 ? '99+' : count}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  tile: {
    width: FACE_SIZE,
    height: FACE_SIZE,
    borderRadius: FACE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
