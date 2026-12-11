import { ChevronDown } from 'lucide-react-native';
import { memo, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
  type WithTimingConfig,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

import {
  CHANNEL_INFO_ACTION_CHEVRON_GAP,
  CHANNEL_INFO_ACTION_CHEVRON_SIZE,
  CHANNEL_INFO_ACTION_HEIGHT,
  CHANNEL_INFO_ACTION_INNER_GAP,
  CHANNEL_INFO_ACTION_LABEL_LINE_HEIGHT,
  CHANNEL_INFO_ACTION_PADDING_TOP,
  CHANNEL_INFO_ACTION_PRESS_IN_MS,
  CHANNEL_INFO_ACTION_PRESS_OUT_MS,
  CHANNEL_INFO_ACTION_PRESS_OVERSHOOT,
  CHANNEL_INFO_ACTION_PRESSED_SCALE,
  CHANNEL_INFO_ACTION_RADIUS,
} from '../../constants/channel-info';
import {
  plateContentOpacity,
  plateFold,
  plateSurfaceOpacity,
} from '../../model/channel-info-collapse';
import { colorOf } from '../../model/token-color';

/** Eases past the end and back, as far as the tension says: 0 is none. */
function overshoot(t: number): number {
  'worklet';
  const s = t - 1;
  return (
    s * s * ((CHANNEL_INFO_ACTION_PRESS_OVERSHOOT + 1) * s + CHANNEL_INFO_ACTION_PRESS_OVERSHOOT) +
    1
  );
}

const PRESS_IN = { duration: CHANNEL_INFO_ACTION_PRESS_IN_MS } satisfies WithTimingConfig;
const PRESS_OUT = {
  duration: CHANNEL_INFO_ACTION_PRESS_OUT_MS,
  easing: overshoot,
} satisfies WithTimingConfig;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type ChannelInfoActionProps = {
  /** The 24 icon, drawn by the caller. */
  icon: ReactNode;
  label: string;
  /** Call carries the header's chevron, so the two read as the same control. */
  chevron?: boolean;
  /** For a toggle (Mute): whether it is on. */
  selected?: boolean;
  /** The plates' height as the header folds them away (`plateHeight`), shared by the row. */
  foldHeight: SharedValue<number>;
  onPress: () => void;
};

/**
 * An action plate: an equal-width card with its icon over its label, which
 * dips when pressed. As the header folds, it folds from the bottom with its
 * corners kept round: the icon and label shrink and fade first, then the plate.
 */
export const ChannelInfoAction = memo(function ChannelInfoAction({
  icon,
  label,
  chevron = false,
  selected,
  foldHeight,
  onPress,
}: ChannelInfoActionProps): ReactElement {
  const chevronColor = colorOf(useCSSVariable('--color-spaces-foreground'));
  const surface = useCSSVariable(cssVar('grouped-surface')) as string;
  const scale = useSharedValue(1);
  const pressAnimatedStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  // A plate shorter than 64 only while the header folds: its own height then,
  // a layout prop, but on one absolutely placed view per plate.
  const frameAnimatedStyle = useAnimatedStyle(() => {
    const height = foldHeight.get();
    return { height, borderRadius: Math.min(CHANNEL_INFO_ACTION_RADIUS, height / 2) };
  });
  const surfaceAnimatedStyle = useAnimatedStyle(() => ({
    opacity: plateSurfaceOpacity(plateFold(foldHeight.get())),
  }));
  const contentAnimatedStyle = useAnimatedStyle(() => {
    const height = foldHeight.get();
    const fold = plateFold(height);
    return {
      opacity: plateContentOpacity(fold),
      // Shrinks about the folding plate's centre.
      transform: [{ translateY: (height - CHANNEL_INFO_ACTION_HEIGHT) / 2 }, { scale: fold }],
    };
  });

  return (
    <AnimatedPressable
      accessibilityRole='button'
      accessibilityLabel={label}
      {...(selected === undefined ? {} : { accessibilityState: { selected } })}
      onPressIn={() => scale.set(withTiming(CHANNEL_INFO_ACTION_PRESSED_SCALE, PRESS_IN))}
      onPressOut={() => scale.set(withTiming(1, PRESS_OUT))}
      onPress={() => {
        void haptics.buttonTap();
        onPress();
      }}
      className='min-w-0 flex-1'
      style={[styles.plate, pressAnimatedStyle]}
    >
      <Animated.View style={[styles.frame, frameAnimatedStyle]}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: surface }, surfaceAnimatedStyle]}
        />
        <Animated.View className='items-center' style={[styles.content, contentAnimatedStyle]}>
          {icon}
          <View className='flex-row items-center' style={styles.label}>
            <Text
              numberOfLines={1}
              className='text-[11px] font-bold text-spaces-foreground'
              style={styles.labelText}
            >
              {label}
            </Text>
            {chevron ? (
              <ChevronDown size={CHANNEL_INFO_ACTION_CHEVRON_SIZE} color={chevronColor} />
            ) : null}
          </View>
        </Animated.View>
      </Animated.View>
    </AnimatedPressable>
  );
});

const styles = StyleSheet.create({
  plate: { height: CHANNEL_INFO_ACTION_HEIGHT },
  frame: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  content: {
    height: CHANNEL_INFO_ACTION_HEIGHT,
    paddingTop: CHANNEL_INFO_ACTION_PADDING_TOP,
    rowGap: CHANNEL_INFO_ACTION_INNER_GAP,
  },
  label: { columnGap: CHANNEL_INFO_ACTION_CHEVRON_GAP },
  labelText: { lineHeight: CHANNEL_INFO_ACTION_LABEL_LINE_HEIGHT },
});
