import { Hash, Lock } from 'lucide-react-native';
import { memo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { PERSON_ROW_HEIGHT } from '@/src/features/people-picker';
import { Checkbox } from '@/src/ui/checkbox';
import { haptics } from '@/src/utils/haptics';

const TILE_SIZE = 46;
const BADGE_SIZE = 21;
const BADGE_VIEW = 24;
const BADGE_INSET = 7;
const BADGE_OFFSET = TILE_SIZE - BADGE_INSET - BADGE_VIEW / 2;

export type CallableChannel = { id: string; name: string; scopeType: string; private?: boolean };

/** A channel's tile: `#`, or a lock for a private one. */
export function ChannelTile({
  channel,
  size = TILE_SIZE,
}: {
  channel: CallableChannel;
  size?: number;
}): ReactElement {
  const foreground = useCSSVariable(cssVar('foreground')) as string;
  const Glyph = channel.private ? Lock : Hash;
  return (
    <View
      className='items-center justify-center rounded-xl bg-spaces-surface-secondary'
      style={{ width: size, height: size }}
    >
      <Glyph size={ICON_SIZE.md} color={foreground} strokeWidth={2} />
    </View>
  );
}

type ChannelRowProps = {
  channel: CallableChannel;
  /** Under the name: what picking it does. */
  detail: string;
  picked: boolean;
  onPress: (channel: CallableChannel) => void;
};

/** A channel to call, drawn like a person's row: a tap picks it, shown by a check on its corner. */
export const ChannelRow = memo(function ChannelRow({
  channel,
  detail,
  picked,
  onPress,
}: ChannelRowProps): ReactElement {
  const highlight = useCSSVariable(cssVar('fill')) as string;
  const background = useCSSVariable(cssVar('background')) as string;

  return (
    <Pressable
      accessibilityRole='radio'
      accessibilityState={{ checked: picked }}
      accessibilityLabel={`#${channel.name}`}
      onPress={() => {
        void haptics.selection();
        onPress(channel);
      }}
      style={({ pressed }) => [styles.row, pressed ? { backgroundColor: highlight } : null]}
    >
      <View style={styles.tile}>
        <ChannelTile channel={channel} />
        <Checkbox
          key={channel.id}
          checked={picked}
          size={BADGE_SIZE}
          cutoutColor={background}
          style={styles.badge}
        />
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} className='text-h4 font-spaces-medium text-spaces-foreground'>
          #{channel.name}
        </Text>
        <Text
          numberOfLines={1}
          className='mt-0.5 text-body-xs font-spaces-normal text-spaces-muted'
        >
          {detail}
        </Text>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    height: PERSON_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  tile: { width: TILE_SIZE, height: TILE_SIZE },
  badge: { position: 'absolute', left: BADGE_OFFSET, top: BADGE_OFFSET },
  text: { flex: 1, minWidth: 0, marginLeft: 14 },
});
