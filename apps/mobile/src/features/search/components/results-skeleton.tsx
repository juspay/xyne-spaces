import { useEffect, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { LIST_LINE_LEADING } from '@/src/features/conversation/components/channel-lists/list-line';

const ROWS = 9;
const FACE = 40;
const BAR = 10;
/** One breath: dim and back, the same for every row. */
const PULSE = { duration: 800, easing: Easing.inOut(Easing.quad) };

/**
 * Rows in the shape of results while the first page loads: a face, a name, a
 * line, and the time. One shared pulse dims the whole block, so it costs one
 * animated view however many rows there are.
 */
export function ResultsSkeleton(): ReactElement {
  const fill = useCSSVariable(cssVar('surface')) as string;
  const pulse = useSharedValue(1);

  useEffect(() => {
    pulse.set(withRepeat(withTiming(0.45, PULSE), -1, true));
  }, [pulse]);

  const pulseAnimatedStyle = useAnimatedStyle(() => ({ opacity: pulse.get() }));
  const bar = { backgroundColor: fill, height: BAR, borderRadius: BAR / 2 };

  return (
    <Animated.View accessibilityLabel='Searching' pointerEvents='none' style={pulseAnimatedStyle}>
      {Array.from({ length: ROWS }, (_, index) => (
        <View key={index} style={styles.row}>
          <View style={styles.leading}>
            <View style={[styles.face, { backgroundColor: fill }]} />
          </View>
          <View style={styles.text}>
            <View style={styles.top}>
              <View style={[bar, styles.name]} />
              <View style={[bar, styles.time]} />
            </View>
            <View style={[bar, styles.line]} />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 72, gap: 12 },
  // The real rows' picture slot, so the faces line up when results arrive.
  leading: { width: LIST_LINE_LEADING, alignItems: 'center' },
  face: { width: FACE, height: FACE, borderRadius: FACE / 2 },
  text: { flex: 1, gap: 12 },
  top: { flexDirection: 'row', justifyContent: 'space-between' },
  name: { width: 96 },
  time: { width: 36 },
  line: { width: '62%' },
});
