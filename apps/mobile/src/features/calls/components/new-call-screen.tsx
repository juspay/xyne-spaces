import { useValue } from '@legendapp/state/react';
import { AnimatedLegendList } from '@legendapp/list/reanimated';
import { useRouter, type Href } from 'expo-router';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChannelScopeType, ChannelVisibility } from '@xyne/shared';
import { useActiveUsers } from '@xyne/shared/hooks';
import type { User } from '@xyne/shared/machines';
import { useUniwind } from 'uniwind';

import {
  CHIPS_MAX_HEIGHT,
  PeopleHeader,
  usePeopleHeaderBaseHeight,
} from '@/src/features/people-picker/components/people-header';
import { PERSON_ROW_HEIGHT, PersonRow } from '@/src/features/people-picker/components/person-row';
import { STEP_BUTTON_CLEARANCE, StepButton } from '@/src/features/people-picker';
import { usePickablePeople } from '@/src/features/people-picker/hooks/use-pickable-people';
import type { ToggleResult } from '@/src/features/people-picker/state/people-selection';
import { searchChannels, useAllVisibleChannels } from '@/src/hooks/useChannels';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { toast } from '@/src/ui/toast';
import { haptics } from '@/src/utils/haptics';

import { useRecentCallees } from '../hooks/use-recent-callees';
import { useStartNewCall } from '../hooks/use-start-new-call';
import { lockedReason, type NewCallTab } from '../model/new-call';
import { newCallSelection, scheduleSelection } from '../state/callee-selection';
import { ChannelRow, type CallableChannel } from './channel-row';
import { PillTabs } from './pill-tabs';
import { RecentCallees } from './recent-callees';

const TABS: ReadonlyArray<{ value: NewCallTab; label: string }> = [
  { value: 'people', label: 'People' },
  { value: 'channels', label: 'Channels' },
];

/** Enough to scroll through; past this the search wants refining. */
const CHANNEL_LIMIT = 60;
const LIST_TOP_GAP = 4;

type Row = { kind: 'person'; person: User } | { kind: 'channel'; channel: CallableChannel };

const keyExtractor = (row: Row): string =>
  row.kind === 'person' ? `p:${row.person.id}` : `c:${row.channel.id}`;
const getItemType = (row: Row): string => row.kind;
const getFixedItemSize = (): number => PERSON_ROW_HEIGHT;

type NewCallScreenProps = {
  /**
   * `call` rings who is picked. `invite` picks who a scheduled call invites,
   * into the Schedule screen's selection, and goes back.
   */
  mode?: 'call' | 'invite';
};

/**
 * Picking people, or a channel, on its own screen.
 *
 * To start a call: people or one public channel, with the people you called
 * lately up top. The button at the corner rings them, and the call screen
 * takes this one's place. A call is people or a channel, never both, as the
 * backend starts it in the channel or in your DM or group DM with the people;
 * while one kind is picked, the other's tab says so and its rows rest.
 *
 * To invite to a scheduled call: people and at most one channel together,
 * as the backend invites the channel and adds the people.
 */
export function NewCallScreen({ mode = 'call' }: NewCallScreenProps): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { theme } = useUniwind();
  const headerBaseHeight = usePeopleHeaderBaseHeight();
  const startCall = useStartNewCall();

  const [tab, setTab] = useState<NewCallTab>('people');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const invite = mode === 'invite';
  const selection = invite ? scheduleSelection : newCallSelection;
  const channel = useValue(selection.channel$);
  const pickedPeople = useValue(selection.people.state$.order);

  // A call's picks go with its screen. An invite's belong to the Schedule
  // screen, which empties them when it closes.
  useEffect(() => {
    if (invite) return undefined;
    return (): void => newCallSelection.reset();
  }, [invite]);

  const people = usePickablePeople(deferredQuery);
  const allChannels = useAllVisibleChannels();
  const publicChannels = useMemo(
    () => allChannels.filter(c => c.scopeType === ChannelScopeType.DEFAULT),
    [allChannels],
  );
  const channels = useMemo((): CallableChannel[] => {
    const trimmed = deferredQuery.trim();
    const found = trimmed
      ? searchChannels(publicChannels, trimmed, CHANNEL_LIMIT)
      : [...publicChannels].sort((a, b) => a.name.localeCompare(b.name)).slice(0, CHANNEL_LIMIT);
    return found.map(c => ({
      id: c.id,
      name: c.name,
      scopeType: c.scopeType,
      private: c.visibility === ChannelVisibility.PRIVATE,
    }));
  }, [deferredQuery, publicChannels]);

  // For the recents' labels.
  const activeUsers = useActiveUsers();
  const namesById = useMemo(() => new Map(activeUsers.map(u => [u.id, u.name])), [activeUsers]);
  const channelsById = useMemo(
    () =>
      new Map(
        publicChannels.map(c => [
          c.id,
          {
            id: c.id,
            name: c.name,
            scopeType: c.scopeType,
            private: c.visibility === ChannelVisibility.PRIVATE,
          },
        ]),
      ),
    [publicChannels],
  );
  const recents = useRecentCallees();

  const toggleChannel = selection.toggleChannel;

  const peopleLocked = !invite && channel !== null;
  const channelsLocked = !invite && pickedPeople.length > 0;
  const locked = tab === 'people' ? peopleLocked : channelsLocked;
  const reason = invite ? null : lockedReason(tab, pickedPeople.length, channel?.name ?? null);

  const rows = useMemo(
    (): Row[] =>
      tab === 'people'
        ? people.map(person => ({ kind: 'person', person }))
        : channels.map(c => ({ kind: 'channel', channel: c })),
    [channels, people, tab],
  );

  const chipsHeight = useSharedValue(0);
  const listAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: chipsHeight.get() }],
  }));

  const onToggled = useCallback((result: ToggleResult) => {
    // A pick clears the search, ready for the next name.
    if (result === 'picked') setQuery('');
  }, []);

  const renderItem = useCallback(
    ({ item }: { item: Row }): ReactElement => {
      const row =
        item.kind === 'person' ? (
          <PersonRow person={item.person} selection={selection.people} onToggled={onToggled} />
        ) : (
          <ChannelRow
            channel={item.channel}
            detail={invite ? 'Everyone in the channel is invited' : 'Rings everyone in the channel'}
            picked={channel?.id === item.channel.id}
            onPress={next => {
              toggleChannel(next);
              setQuery('');
            }}
          />
        );
      // Resting rows can't be picked: the other kind is.
      return locked ? (
        <View pointerEvents='none' style={styles.locked}>
          {row}
        </View>
      ) : (
        row
      );
    },
    [channel?.id, invite, locked, onToggled, selection.people, toggleChannel],
  );

  const clearOtherKind = useCallback(() => {
    void haptics.selection();
    if (tab === 'people') selection.channel$.set(null);
    else selection.people.reset();
  }, [selection, tab]);

  const listHeader = (
    <View>
      <View className='px-4 pb-1 pt-1'>
        <PillTabs
          options={TABS}
          value={tab}
          onValueChange={setTab}
          accessibilityLabel='Call people or a channel'
          capsuleClassName='bg-spaces-surface'
        />
      </View>
      {query.trim().length === 0 && !invite ? (
        <RecentCallees
          selection={selection.people}
          callees={recents}
          nameOf={id => namesById.get(id)}
          channelOf={id => channelsById.get(id)}
          pickedChannelId={channel?.id ?? null}
          onToggleChannel={toggleChannel}
          peopleLocked={peopleLocked}
          channelsLocked={channelsLocked}
        />
      ) : null}
      {reason ? (
        <View className='mx-4 mt-3 flex-row items-center gap-3 rounded-2xl bg-spaces-surface px-4 py-3'>
          <Text className='flex-1 text-body-sm font-spaces-normal text-spaces-muted'>{reason}</Text>
          <Pressable
            accessibilityRole='button'
            hitSlop={8}
            onPress={clearOtherKind}
            className='active:opacity-pressed'
          >
            <Text className='text-body-sm font-spaces-semibold text-spaces-link'>
              {tab === 'people' ? 'Remove' : 'Clear'}
            </Text>
          </Pressable>
        </View>
      ) : null}
      <Text className='px-4 pb-1 pt-4 text-body-sm font-spaces-medium text-spaces-muted'>
        {tab === 'people' ? 'Everyone' : 'Channels'}
      </Text>
    </View>
  );

  const start = (): void => {
    if (invite) {
      router.back();
      return;
    }
    const target = channel
      ? ({ kind: 'channel', channelId: channel.id, scopeType: channel.scopeType } as const)
      : pickedPeople.length > 0
        ? ({ kind: 'people', userIds: pickedPeople } as const)
        : null;
    if (target === null) {
      toast.show({
        id: 'new-call-empty',
        tone: 'warning',
        title: 'Pick someone to call, or a channel',
      });
      return;
    }
    if (!startCall(target)) return;
    // Leaves first, then opens the call, as the instant-call tray does: back
    // from the call lands where New call was opened, not on it again.
    router.back();
    router.push('/(protected)/native-call' as Href);
  };

  return (
    <View className='flex-1 bg-spaces-background'>
      {/* The list is what the header frosts; the header floats over it. */}
      <BlurTarget style={styles.fill}>
        <Animated.View style={[styles.fill, listAnimatedStyle]}>
          <AnimatedLegendList
            data={rows}
            renderItem={renderItem}
            keyExtractor={keyExtractor}
            getItemType={getItemType}
            getFixedItemSize={getFixedItemSize}
            estimatedItemSize={PERSON_ROW_HEIGHT}
            recycleItems
            drawDistance={600}
            // Recycled rows keep their instance; a theme switch or a new lock must redraw them.
            extraData={`${theme}:${locked}:${channel?.id ?? ''}`}
            ListHeaderComponent={listHeader}
            ListEmptyComponent={<NoMatches tab={tab} searching={query.trim().length > 0} />}
            keyboardDismissMode='on-drag'
            keyboardShouldPersistTaps='handled'
            showsVerticalScrollIndicator={false}
            style={styles.fill}
            contentContainerStyle={{
              paddingTop: headerBaseHeight + LIST_TOP_GAP,
              paddingBottom: insets.bottom + STEP_BUTTON_CLEARANCE + CHIPS_MAX_HEIGHT,
            }}
          />
        </Animated.View>
      </BlurTarget>

      <PeopleHeader
        title={invite ? 'Invite' : 'New call'}
        selection={selection.people}
        emptySubtitle={
          invite
            ? channel
              ? `Everyone in #${channel.name} is invited`
              : 'People, and at most one channel'
            : channel
              ? `Everyone in #${channel.name} will ring`
              : 'Audio call · people, or one channel'
        }
        searchPlaceholder='Search people and channels'
        chipsHeight={chipsHeight}
        query={query}
        onChangeQuery={setQuery}
      />

      <StepButton
        icon={invite ? 'done' : 'call'}
        accessibilityLabel={invite ? 'Done' : 'Start call'}
        onPress={start}
      />
    </View>
  );
}

function NoMatches({ tab, searching }: { tab: NewCallTab; searching: boolean }): ReactElement {
  const what = tab === 'people' ? 'No one found' : 'No channels found';
  return (
    <View className='items-center px-8 pt-12'>
      <Text className='mb-1 text-h4 font-spaces-medium text-spaces-foreground'>
        {searching ? what : tab === 'people' ? 'No one to call yet' : 'No channels'}
      </Text>
      <Text className='text-center text-body-sm font-spaces-normal text-spaces-muted'>
        {searching ? 'Try another name.' : 'They show up here once you have some.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  locked: { opacity: 0.4 },
});
