import { LinearGradient } from 'expo-linear-gradient';
import { memo, useMemo, type ReactElement } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useCSSVariable } from 'uniwind';

import { withAlpha } from '@/src/utils/color';

import { TAB_BAR_FADE_ALPHAS, TAB_BAR_FADE_HEIGHT } from '../constants';

type TabBarBackdropProps = {
  /** From the screen's bottom edge to where the fade begins. */
  height: number;
};

type Gradient = {
  colors: readonly [string, string, ...string[]];
  locations: readonly [number, number, ...number[]];
};

/**
 * The fade behind the tab bar: the screen's own background colour, clear at
 * the band's top edge, building up over `TAB_BAR_FADE_HEIGHT` and holding at
 * its last stop down to the bottom edge.
 *
 * A fade, not a blur: the list simply fades out under the bar, the same on
 * both platforms, and it costs one gradient.
 */
export const TabBarBackdrop = memo(function TabBarBackdrop({
  height,
}: TabBarBackdropProps): ReactElement | null {
  const background = useCSSVariable('--color-spaces-surface-default') as string;

  const gradient = useMemo((): Gradient => {
    const span = height > 0 ? Math.min(TAB_BAR_FADE_HEIGHT / height, 1) : 1;
    const last = TAB_BAR_FADE_ALPHAS.length - 1;
    const colors = TAB_BAR_FADE_ALPHAS.map(alpha => withAlpha(background, alpha));
    const locations = TAB_BAR_FADE_ALPHAS.map((_, index) => (index / last) * span);
    return {
      // The extra stop holds the last alpha from the end of the fade to the bottom edge.
      colors: [...colors, colors[last]] as unknown as Gradient['colors'],
      locations: [...locations, 1] as unknown as Gradient['locations'],
    };
  }, [background, height]);

  if (Platform.OS === 'web') return null;

  return (
    <View pointerEvents='none' style={[styles.band, { height }]}>
      <LinearGradient
        colors={gradient.colors}
        locations={gradient.locations}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  band: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
});
