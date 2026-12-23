import { useValue } from '@legendapp/state/react';
import { memo, useMemo, type ReactElement } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { Avatar } from '@/src/ui';
import { Checkbox } from '@/src/ui/checkbox';
import { haptics } from '@/src/utils/haptics';

import type { Callee } from '../model/new-call';
import type { PeopleSelection } from '@/src/features/people-picker/state/people-selection';
import { ChannelTile, type CallableChannel } from './channel-row';

const FACE_SIZE = 52;
const ITEM_WIDTH = 72;
const BADGE_SIZE = 21;
const BADGE_OFFSET = FACE_SIZE - 14;

type RecentCalleesProps = {
  /** The people the flow has picked, which a face's tap toggles. */
  selection: PeopleSelection;
  callees: readonly Callee[];
  /** Names, for the labels under the faces. */
  nameOf: (personId: string) => string | undefined;
  channelOf: (channelId: string) => CallableChannel | undefined;
  pickedChannelId: string | null;
  onToggleChannel: (channel: CallableChannel) => void;
  /** People or channels can't be picked right now: the other kind is. */
  peopleLocked: boolean;
  channelsLocked: boolean;
};

/** Who you called lately, as faces to tap: one tap picks, another puts back. */
export function RecentCallees({
  selection,
  callees,
  nameOf,
  channelOf,
  pickedChannelId,
  onToggleChannel,
  peopleLocked,
  channelsLocked,
}: RecentCalleesProps): ReactElement | null {
  const items = callees.filter(c =>
    c.kind === 'person' ? nameOf(c.id) !== undefined : channelOf(c.id) !== undefined,
  );
  if (items.length === 0) return null;

  return (
    <View>
      <Text className='px-4 pb-2 pt-4 text-body-sm font-spaces-medium text-spaces-muted'>
        Recent
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps='handled'
        contentContainerStyle={styles.strip}
      >
        {items.map(callee =>
          callee.kind === 'person' ? (
            <RecentPerson
              key={`p:${callee.id}`}
              id={callee.id}
              selection={selection}
              name={nameOf(callee.id) ?? ''}
              locked={peopleLocked}
            />
          ) : (
            <RecentChannel
              key={`c:${callee.id}`}
              channel={channelOf(callee.id)!}
              picked={pickedChannelId === callee.id}
              locked={channelsLocked}
              onPress={onToggleChannel}
            />
          ),
        )}
      </ScrollView>
    </View>
  );
}

const RecentPerson = memo(function RecentPerson({
  id,
  selection,
  name,
  locked,
}: {
  id: string;
  selection: PeopleSelection;
  name: string;
  locked: boolean;
}): ReactElement {
  const checked = useValue(() => selection.isPersonPicked$(id).get() === true);
  const background = useCSSVariable(cssVar('background')) as string;
  const userIds = useMemo(() => [id], [id]);

  return (
    <Pressable
      accessibilityRole='checkbox'
      accessibilityState={{ checked, disabled: locked }}
      accessibilityLabel={name}
      disabled={locked}
      onPress={() => {
        void haptics.selection();
        selection.togglePerson(id);
      }}
      style={[styles.item, locked ? styles.locked : null]}
    >
      <View style={styles.face}>
        <Avatar userIds={userIds} size={FACE_SIZE} />
        <Checkbox
          checked={checked}
          size={BADGE_SIZE}
          cutoutColor={background}
          style={styles.badge}
        />
      </View>
      <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-foreground'>
        {name.split(' ')[0]}
      </Text>
    </Pressable>
  );
});

function RecentChannel({
  channel,
  picked,
  locked,
  onPress,
}: {
  channel: CallableChannel;
  picked: boolean;
  locked: boolean;
  onPress: (channel: CallableChannel) => void;
}): ReactElement {
  const background = useCSSVariable(cssVar('background')) as string;
  return (
    <Pressable
      accessibilityRole='radio'
      accessibilityState={{ checked: picked, disabled: locked }}
      accessibilityLabel={`#${channel.name}`}
      disabled={locked}
      onPress={() => {
        void haptics.selection();
        onPress(channel);
      }}
      style={[styles.item, locked ? styles.locked : null]}
    >
      <View style={styles.face}>
        <ChannelTile channel={channel} size={FACE_SIZE} />
        <Checkbox
          checked={picked}
          size={BADGE_SIZE}
          cutoutColor={background}
          style={styles.badge}
        />
      </View>
      <Text numberOfLines={1} className='text-body-xs font-spaces-normal text-spaces-foreground'>
        #{channel.name}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: { paddingHorizontal: 8, gap: 4 },
  item: { width: ITEM_WIDTH, alignItems: 'center', gap: 6, paddingVertical: 4 },
  locked: { opacity: 0.4 },
  face: { width: FACE_SIZE, height: FACE_SIZE },
  badge: { position: 'absolute', left: BADGE_OFFSET, top: BADGE_OFFSET },
});
