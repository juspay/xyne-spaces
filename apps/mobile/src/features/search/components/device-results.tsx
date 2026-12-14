import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { memo, useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { ListEmpty } from '@/src/features/conversation/components/channel-lists/list-empty';
import {
  ListLine,
  ListLineDetail,
} from '@/src/features/conversation/components/channel-lists/list-line';
import { PersonFace } from '@/src/features/conversation/components/person-face';
import type { SearchNavigation } from '@/src/features/global-search/hooks/use-search-navigation';
import type { SearchPersonItem } from '@/src/features/global-search/types';
import { HashGlyph, LockGlyph, SearchGlyph } from '@/src/ui/icons';

import type { DeviceChannel, DeviceResults } from '../hooks/use-device-search';

import { EmptyRoom } from './server-results';

const FACE_SIZE = 40;
const TILE_ICON_SIZE = 20;

type Row =
  | { kind: 'person'; key: string; person: SearchPersonItem }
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
    ? results.people.map(person => ({ kind: 'person', key: `person:${person.id}`, person }))
    : results.channels.map(channel => ({ kind: 'channel', key: `channel:${channel.id}`, channel }));
}

/**
 * People or channels found on the device: everyone, or every channel, until
 * something is typed. The list scrolls under the floating top row and tabs,
 * and back to the top when the tab changes.
 */
export function DeviceResultsList({
  results,
  query,
  mode,
  contentTop,
  navigation,
}: DeviceResultsListProps): ReactElement {
  const { bottom } = useSafeAreaInsets();
  const listRef = useRef<LegendListRef>(null);
  const rows = useMemo(() => toRows(results, mode), [mode, results]);

  // A new tab starts at the top.
  useEffect(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, [mode]);

  const { openPerson, openChannel } = navigation;
  const renderItem = useCallback(
    ({ item }: { item: Row }): ReactElement =>
      item.kind === 'person' ? (
        <PersonRow person={item.person} onOpen={openPerson} />
      ) : (
        <ChannelRow channel={item.channel} onOpen={openChannel} />
      ),
    [openChannel, openPerson],
  );

  const empty =
    query.trim() === '' ? null : (
      <EmptyRoom>
        <ListEmpty
          icon={SearchGlyph}
          title={mode === 'people' ? 'No people' : 'No channels'}
          body={`Nothing on this device matches "${query.trim()}".`}
        />
      </EmptyRoom>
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
  grow: { flexGrow: 1 },
  tile: {
    width: FACE_SIZE,
    height: FACE_SIZE,
    borderRadius: FACE_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
