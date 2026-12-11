import { LinearGradient } from 'expo-linear-gradient';
import { useMemo, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { withAlpha } from '@/src/utils/color';

import { SEARCH_FIELD_HEIGHT, SEARCH_HEADER_HEIGHT, SEARCH_TABS_HEIGHT } from '../constants';

/** Telegram's search fade: the screen's colour at 70%, then clear over 54. */
const FADE_ALPHA = 0.7;
const FADE_LENGTH = 54;
/** The same ease-in-out as Telegram's, sampled at 8 stops so it shows no bands. */
const FADE_STOPS = 8;

function easeInOut(t: number): number {
  // cubic-bezier(0.42, 0, 0.58, 1), close enough at 8 stops.
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** How far down the top row and the tabs reach; pad the results by this. */
export function useSearchChromeHeight(): number {
  return useSafeAreaInsets().top + SEARCH_HEADER_HEIGHT + SEARCH_TABS_HEIGHT;
}

type SearchChromeProps = {
  /** The screen's background, which the results fade into under the chrome. */
  backgroundColor: string;
  /** Rows laid under the tabs, like the filter chips; the fade reaches past them. */
  extraHeight?: number;
  children: ReactNode;
};

/**
 * The top row and the tabs, floating over the results. Behind them, no blur:
 * the screen's colour at 70% down to the field's bottom edge, then fading out
 * over the tabs, so the results stay sharp and fade as they go under. Lay it
 * after the results, which sit in a `BlurTarget` for the glass.
 */
export function SearchChrome({
  backgroundColor,
  extraHeight = 0,
  children,
}: SearchChromeProps): ReactElement {
  const { top } = useSafeAreaInsets();
  const solidTo = top + (SEARCH_HEADER_HEIGHT + SEARCH_FIELD_HEIGHT) / 2;
  const fadeLength = FADE_LENGTH + extraHeight;
  const height = solidTo + fadeLength;

  const gradient = useMemo(() => {
    const colors: string[] = [withAlpha(backgroundColor, FADE_ALPHA)];
    const locations: number[] = [0];
    for (let i = 0; i < FADE_STOPS; i++) {
      const t = i / (FADE_STOPS - 1);
      colors.push(withAlpha(backgroundColor, FADE_ALPHA * (1 - easeInOut(t))));
      locations.push((solidTo + t * fadeLength) / height);
    }
    return { colors, locations };
  }, [backgroundColor, fadeLength, height, solidTo]);

  return (
    <View pointerEvents='box-none' style={styles.root}>
      <LinearGradient
        pointerEvents='none'
        colors={gradient.colors as [string, string, ...string[]]}
        locations={gradient.locations as [number, number, ...number[]]}
        style={[styles.fade, { height }]}
      />
      <View pointerEvents='box-none' style={{ paddingTop: top }}>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', top: 0, left: 0, right: 0 },
  fade: { position: 'absolute', top: 0, left: 0, right: 0 },
});
