import { useValue } from '@legendapp/state/react';
import { useIsFocused } from 'expo-router/react-navigation';
import { X } from 'lucide-react-native';
import { useEffect, type ReactElement } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useCSSVariable } from 'uniwind';

import { Portal } from '@/src/components/primitives/portal';
import { TAB_OVERLAY_PORTAL_HOST } from '@/src/components/tab-pager/tab-overlay-portal';
import { DURATION, ICON_SIZE, cssVar } from '@/src/design-system';
import { useSpacesTabBarHeight } from '@/src/features/bottom-navigation';
import {
  TAB_BAR_HORIZONTAL_PADDING,
  useTabBarPalette,
} from '@/src/features/bottom-navigation/constants';
import { FAB_GAP } from '@/src/features/quick-actions/constants';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { useGlassColors } from '@/src/ui/glass-button';
import { haptics } from '@/src/utils/haptics';

import {
  activityPreferences$,
  applyActivityPreferences,
  setUnreadOnly,
} from '../state/preferences-store';

const PORTAL_NAME = 'activity-unreads-button';
const MORPH_MS = DURATION.normal;
const PILL_HEIGHT = 44;
const PILL_RADIUS = PILL_HEIGHT / 2;
const BORDER_WIDTH = 0.6;
const CLOSE_GAP = 6;
/** The room the close mark takes once it is in: its gap plus its glyph. */
const CLOSE_SLOT = CLOSE_GAP + ICON_SIZE.sm;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const styles = StyleSheet.create({
  pill: {
    position: 'absolute',
    height: PILL_HEIGHT,
    borderRadius: PILL_RADIUS,
    borderWidth: BORDER_WIDTH,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
  },
  clip: { overflow: 'hidden', borderRadius: PILL_RADIUS },
  closeSlot: { overflow: 'hidden', flexDirection: 'row', alignItems: 'center' },
});

/**
 * Narrows the feed to unread activities. Off, a glass pill reading "Unreads",
 * the same glass as the bottom bar under it; on, the accent fills it and it
 * widens to make room for a close mark, all in one motion driven by a single
 * shared value.
 *
 * Drawn through the shell's overlay host so it sits above the bottom bar, and
 * only while this tab is in front.
 */
export function ActivityUnreadsButton(): ReactElement | null {
  const isFocused = useIsFocused();
  const barHeight = useSpacesTabBarHeight();
  const unreadOnly = useValue(activityPreferences$.unreadOnly);
  const palette = useTabBarPalette();
  const { shadow } = useGlassColors('bar');

  const accent = useCSSVariable(cssVar('accent')) as string;
  const offBorder = useCSSVariable(cssVar('border')) as string;
  const offText = useCSSVariable(cssVar('foreground')) as string;
  const onText = useCSSVariable(cssVar('accent-foreground')) as string;

  const progress = useSharedValue(unreadOnly ? 1 : 0);

  // The one place the morph starts, whoever changed the preference. Starting it
  // anywhere else as well would restart it here and cancel that run, and a
  // cancelled run never reports that it finished. The feed is rebuilt once the
  // morph has settled, so the rebuild does not compete with it for frames; a
  // newer tap cancels this run and its own run applies instead.
  useEffect(() => {
    const target = unreadOnly ? 1 : 0;
    progress.set(
      withTiming(target, { duration: MORPH_MS }, finished => {
        if (finished) scheduleOnRN(applyActivityPreferences);
      }),
    );
  }, [unreadOnly, progress]);

  const borderStyle = useAnimatedStyle(() => ({
    borderColor: interpolateColor(progress.get(), [0, 1], [offBorder, accent]),
  }));

  // The accent is a layer over the glass, faded in, so the glass stays
  // underneath rather than being swapped for a flat colour.
  const accentStyle = useAnimatedStyle(() => ({ opacity: progress.get() }));

  const labelStyle = useAnimatedStyle(() => ({
    color: interpolateColor(progress.get(), [0, 1], [offText, onText]),
  }));

  const closeStyle = useAnimatedStyle(() => ({
    width: progress.get() * CLOSE_SLOT,
    opacity: progress.get(),
  }));

  if (!isFocused) return null;

  const toggle = (): void => {
    const next = !activityPreferences$.unreadOnly.peek();
    void haptics.buttonTap();
    setUnreadOnly(next);
  };

  return (
    <Portal name={PORTAL_NAME} hostName={TAB_OVERLAY_PORTAL_HOST}>
      <View pointerEvents='box-none' style={StyleSheet.absoluteFill}>
        <AnimatedPressable
          collapsable={false}
          accessibilityRole='switch'
          accessibilityLabel='Unreads'
          accessibilityState={{ checked: unreadOnly }}
          {...(unreadOnly ? { accessibilityHint: 'Shows all activity again' } : {})}
          onPress={toggle}
          style={[
            styles.pill,
            { bottom: barHeight + FAB_GAP, right: TAB_BAR_HORIZONTAL_PADDING, boxShadow: shadow },
            borderStyle,
          ]}
        >
          <View pointerEvents='none' style={[StyleSheet.absoluteFill, styles.clip]}>
            <ChromeBlur variant='bar' color={palette.background} cornerRadius={PILL_RADIUS} />
            <Animated.View
              style={[StyleSheet.absoluteFill, { backgroundColor: accent }, accentStyle]}
            />
          </View>
          <Animated.Text className='text-body-sm font-spaces-semibold' style={labelStyle}>
            Unreads
          </Animated.Text>
          <Animated.View style={[styles.closeSlot, closeStyle]}>
            <View style={{ width: CLOSE_GAP }} />
            <X size={ICON_SIZE.sm} color={onText} strokeWidth={2.5} />
          </Animated.View>
        </AnimatedPressable>
      </View>
    </Portal>
  );
}
