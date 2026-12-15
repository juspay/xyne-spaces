import { useEffect, useRef, type ReactElement } from 'react';
import { Pressable, StyleSheet, type ViewStyle } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useCSSVariable } from 'uniwind';

import { OPACITY, white } from '@/src/design-system';
import { haptics } from '@/src/utils/haptics';

type SwitchSize = 'default' | 'compact';

/** `compact` is Figma's 40 × 24 "Toggle": a 20 thumb with a softer shadow. */
const SIZES = {
  default: {
    trackWidth: 52,
    trackHeight: 32,
    thumbSize: 26,
    thumbShadow: '0px 1px 3px rgba(0, 0, 0, 0.25)',
  },
  compact: {
    trackWidth: 40,
    trackHeight: 24,
    thumbSize: 20,
    thumbShadow: '0px 1px 2px rgba(18, 20, 28, 0.06), 0px 2px 6px rgba(18, 20, 28, 0.035)',
  },
} as const satisfies Record<SwitchSize, object>;

const OFF_TRACK_TOKEN = {
  surface: '--color-spaces-surface',
  outline: '--color-spaces-border',
} as const;

const THUMB_COLOR = white[100];

/**
 * Duration-based, so the slide ends — and `onSettled` fires — when it says it
 * will. A physical spring only reports "finished" once it has crept inside its
 * rest thresholds, which for a damped one is several times longer than the
 * motion the eye sees.
 */
const SPRING = { duration: 220, dampingRatio: 1 } as const;

export type SwitchProps = {
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  /** Called after the slide has come to rest. */
  onSettled?: () => void;
  /** Defaults to the 52 × 32 switch; `compact` is the conversation screens' toggle. */
  size?: SwitchSize;
  /** The off track's colour; `outline` stays visible on a surface-coloured row. */
  offTrack?: keyof typeof OFF_TRACK_TOKEN;
};

/**
 * An on/off switch: a pill that fills with the theme accent and a white thumb
 * that slides across it.
 *
 * Controlled. The thumb and the fill are driven by one shared value, animated
 * toward `value` whenever it changes, on the UI thread, so a toggle from
 * elsewhere animates exactly like a tap.
 *
 * `onSettled` fires once the slide has come to rest (and not if a second tap
 * interrupted it). It is for the parent that has expensive work to do about
 * the change and would rather do it after the control has finished moving
 * than while it is.
 *
 * The spring and the thumb-and-track geometry follow the Discord switch in
 * the make-it-animated reference, minus its check/cross glyphs.
 */
export function Switch({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  onSettled,
  size = 'default',
  offTrack = 'surface',
}: SwitchProps): ReactElement {
  const offColor = useCSSVariable(OFF_TRACK_TOKEN[offTrack]) as string;
  const onColor = useCSSVariable('--color-spaces-accent') as string;
  const { track, thumb, travel } = SIZE_STYLES[size];

  const progress = useSharedValue(value ? 1 : 0);

  const hasPlaced = useRef(false);
  useEffect(() => {
    const target = value ? 1 : 0;
    if (!hasPlaced.current) {
      // First render: already in place, nothing to settle.
      hasPlaced.current = true;
      return;
    }
    progress.set(
      withSpring(target, SPRING, finished => {
        if (finished && onSettled !== undefined) scheduleOnRN(onSettled);
      }),
    );
  }, [onSettled, progress, value]);

  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(progress.get(), [0, 1], [offColor, onColor]),
  }));

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: progress.get() * travel }],
  }));

  return (
    <Pressable
      accessibilityRole='switch'
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={() => {
        void haptics.selection();
        onValueChange(!value);
      }}
      style={disabled ? styles.disabled : null}
    >
      <Animated.View style={[track, trackStyle]}>
        <Animated.View style={[thumb, thumbStyle]} />
      </Animated.View>
    </Pressable>
  );
}

function sizeStyles(size: SwitchSize): { track: ViewStyle; thumb: ViewStyle; travel: number } {
  const { trackWidth, trackHeight, thumbSize, thumbShadow } = SIZES[size];
  const inset = (trackHeight - thumbSize) / 2;
  return {
    travel: trackWidth - thumbSize - inset * 2,
    ...StyleSheet.create({
      track: {
        width: trackWidth,
        height: trackHeight,
        borderRadius: trackHeight / 2,
        padding: inset,
      },
      thumb: {
        width: thumbSize,
        height: thumbSize,
        borderRadius: thumbSize / 2,
        backgroundColor: THUMB_COLOR,
        boxShadow: thumbShadow,
      },
    }),
  };
}

const SIZE_STYLES = { default: sizeStyles('default'), compact: sizeStyles('compact') };

const styles = StyleSheet.create({
  disabled: {
    opacity: OPACITY.disabled,
  },
});
