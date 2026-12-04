import { useEffect, useRef, type ReactElement } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { haptics } from '@/src/utils/haptics';

import { colorOf } from '../model/token-color';

/** Figma "Toggle": 40 × 24 with a 20 thumb. */
const TRACK_WIDTH = 40;
const TRACK_HEIGHT = 24;
const THUMB_SIZE = 20;
const INSET = (TRACK_HEIGHT - THUMB_SIZE) / 2;
const THUMB_TRAVEL = TRACK_WIDTH - THUMB_SIZE - INSET * 2;
const THUMB_COLOR = '#FFFFFF';

/** The shared switch's slide, so the two toggles move alike. */
const SPRING = { duration: 220, dampingRatio: 1 } as const;

type CompactToggleProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
};

/**
 * The conversation screens' on/off toggle: the shared switch's behaviour at
 * Figma's smaller size. Its off track is the outline colour, because the
 * shared switch's surface-coloured one vanishes on a surface-coloured row.
 *
 * Controlled. One shared value drives the thumb and the fill toward `value`,
 * so a change from elsewhere animates exactly like a tap.
 */
export function CompactToggle({
  value,
  onValueChange,
  accessibilityLabel,
}: CompactToggleProps): ReactElement {
  const [offToken, onToken] = useCSSVariable(['--color-spaces-outline', '--color-spaces-accent']);
  const offColor = colorOf(offToken);
  const onColor = colorOf(onToken);

  const progress = useSharedValue(value ? 1 : 0);

  const hasPlaced = useRef(false);
  useEffect(() => {
    if (!hasPlaced.current) {
      // First render: already in place.
      hasPlaced.current = true;
      return;
    }
    progress.set(withSpring(value ? 1 : 0, SPRING));
  }, [progress, value]);

  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.get(), [0, 1], [offColor, onColor]),
  }));

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.get() * THUMB_TRAVEL }],
  }));

  return (
    <Pressable
      accessibilityRole='switch'
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value }}
      hitSlop={8}
      onPress={() => {
        void haptics.selection();
        onValueChange(!value);
      }}
    >
      <Animated.View style={[styles.track, trackStyle]}>
        <Animated.View style={[styles.thumb, thumbStyle]} />
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    padding: INSET,
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: THUMB_COLOR,
    boxShadow: '0px 1px 2px rgba(18, 20, 28, 0.06), 0px 2px 6px rgba(18, 20, 28, 0.035)',
  },
});
