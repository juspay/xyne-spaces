import { useValue } from '@legendapp/state/react';
import { useEffect, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type WithTimingConfig,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { DURATION, ICON_SIZE, cssVar } from '@/src/design-system';
import { useUser } from '@/src/hooks/useUsers';
import { AvatarFace } from '@/src/ui/avatar';
import { CloseGlyph } from '@/src/ui/icons';
import { haptics } from '@/src/utils/haptics';

import type { PeopleSelection } from '../state/people-selection';

export const CHIP_HEIGHT = 32;
/** The avatar fills the chip's height: a circle at its start. */
const AVATAR_SIZE = CHIP_HEIGHT;
/** A long name stops at about half the screen, so a row holds two at least. */
const NAME_MAX_WIDTH = 140;

// No entering, exiting or layout animations: the chips sit in a scroller, and
// on Android those leave chips stuck — drawn where they used to be, or held at
// the zoom's first frame, a zero-size chip whose row still takes its space.
// A chip grows in on a value of its own instead, which nothing can strand; one
// that goes simply goes, and the chips after it jump to their places.
const CHIP_APPEAR_FROM = 0.6;

const ARM_TIMING = { duration: DURATION.fast } satisfies WithTimingConfig;

/**
 * Someone picked, in the header. A first tap arms it: the whole chip turns
 * the accent colour, and the avatar gives way to a cross that turns into
 * place. A second tap removes them. Tapping another chip moves the arming
 * there.
 */
export function SelectedChip({
  id,
  selection,
}: {
  id: string;
  selection: PeopleSelection;
}): ReactElement {
  const person = useUser(id);
  const armed = useValue(() => selection.state$.armedChipId.get() === id);
  const surface = useCSSVariable(cssVar('surface')) as string;
  const accent = useCSSVariable(cssVar('accent')) as string;
  const onAccent = useCSSVariable(cssVar('accent-foreground')) as string;
  const name = person?.name ?? '';

  const appear = useSharedValue(0);
  useEffect(() => {
    appear.set(withTiming(1, ARM_TIMING));
  }, [appear]);
  const appearAnimatedStyle = useAnimatedStyle(() => ({
    opacity: appear.get(),
    transform: [{ scale: CHIP_APPEAR_FROM + (1 - CHIP_APPEAR_FROM) * appear.get() }],
  }));

  // Each its own style: a colour fade restarted by anything else moving would crawl.
  const chipAnimatedStyle = useAnimatedStyle(() => ({
    backgroundColor: withTiming(armed ? accent : surface, ARM_TIMING),
  }));
  const avatarAnimatedStyle = useAnimatedStyle(() => ({
    opacity: withTiming(armed ? 0 : 1, ARM_TIMING),
  }));
  const removeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: withTiming(armed ? 1 : 0, ARM_TIMING),
    transform: [{ rotate: withTiming(armed ? '0deg' : '-45deg', ARM_TIMING) }],
  }));

  return (
    <Animated.View style={appearAnimatedStyle}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={name}
        accessibilityHint={armed ? 'Removes them' : 'Tap again to remove them'}
        onPress={() => {
          void haptics.selection();
          selection.tapPersonChip(id);
        }}
      >
        <Animated.View style={[styles.chip, chipAnimatedStyle]}>
          <Animated.View style={[styles.avatar, avatarAnimatedStyle]}>
            <AvatarFace userId={id} size={AVATAR_SIZE} radius={AVATAR_SIZE / 2} />
          </Animated.View>
          <Animated.View
            pointerEvents='none'
            style={[styles.avatar, styles.remove, removeAnimatedStyle]}
          >
            <CloseGlyph size={ICON_SIZE.md} color={onAccent} />
          </Animated.View>
          <Text
            numberOfLines={1}
            style={[styles.name, armed ? { color: onAccent } : null]}
            className='text-body-sm font-spaces-normal text-spaces-foreground'
          >
            {name}
          </Text>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  chip: {
    height: CHIP_HEIGHT,
    borderRadius: CHIP_HEIGHT / 2,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: AVATAR_SIZE,
    paddingRight: 12,
    overflow: 'hidden',
  },
  avatar: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
  },
  remove: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    marginLeft: 8,
    maxWidth: NAME_MAX_WIDTH,
  },
});
