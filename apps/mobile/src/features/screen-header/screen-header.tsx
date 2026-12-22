import { LinearGradient } from 'expo-linear-gradient';
import { useRouter, type Href } from 'expo-router';
import { Search } from 'lucide-react-native';
import { useMemo, type ReactElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { AppHeader } from '@/src/components/app-header';
import Avatar from '@/src/components/ui/avatar';
import { PresenceDot } from '@/src/components/ui/presence-dot';
import { useAuth } from '@/src/contexts/AuthContext';
import { ICON_SIZE, cssVar, useIsDark, type SemanticRole } from '@/src/design-system';
import type { GlobalSearchTab } from '@/src/features/global-search';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { haptics } from '@/src/utils/haptics';

import { LiveSyncStatus } from './live-sync-status';

/**
 * The title row's height, below the status bar.
 *
 * Fixed rather than measured, because the list under the header needs it on
 * its first frame: a measured height would arrive a frame late and the list
 * would jump by it.
 */
export const SCREEN_HEADER_BAR_HEIGHT = 58;

/** The header's full height, status bar included — what a list pads its top by. */
export function useScreenHeaderHeight(): number {
  return useSafeAreaInsets().top + SCREEN_HEADER_BAR_HEIGHT;
}

const AVATAR_SIZE = 32;

/**
 * The shadow under the header once rows scroll beneath it, so the header reads
 * as its own layer rather than running into the list. At the top of the list
 * nothing is under the header, so there is no shadow.
 *
 * Measured against a reference header on the same phone: a short shadow, dark
 * at the header's edge and gone within a few points. It doesn't follow the
 * scroll; once rows pass under, it fades in on its own clock.
 */
const SCROLL_SHADOW = {
  height: 3,
  /** Rows have to pass this far under the header before the shadow shows. */
  showAfter: 5,
  /** The fade, in ms, with an ease-out-quint curve: quick to arrive, slow to settle. */
  fadeDuration: 350,
  /** Falls off fast, with a faint tail. */
  locations: [0, 0.35, 0.6, 1],
  /** Darker in dark mode, where the light one would vanish into the page. */
  colors: {
    light: ['rgba(0,0,0,0.063)', 'rgba(0,0,0,0.035)', 'rgba(0,0,0,0.008)', 'rgba(0,0,0,0)'],
    dark: ['rgba(0,0,0,0.35)', 'rgba(0,0,0,0.2)', 'rgba(0,0,0,0.045)', 'rgba(0,0,0,0)'],
  },
} as const;

const SHADOW_EASING = Easing.bezier(0.23, 1, 0.32, 1);

type ScreenHeaderProps = {
  title: string;
  /**
   * The category search opens on, matching what this screen lists. Left out
   * when search has no category for it, and then the header has no search.
   */
  searchTab?: GlobalSearchTab;
  /** The page colour the header frosts over. A screen of grouped cards passes `background-secondary`. */
  background?: SemanticRole;
  /**
   * How far the list under the header has scrolled, written by the list. The
   * header shows its shadow once rows pass under it; without it, never.
   */
  scrollOffset?: SharedValue<number>;
};

/**
 * The top of a redesigned tab screen: the workspace switcher and its title on
 * the left, then live sync, search and the profile avatar on the right. The
 * switcher opens the same workspace drawer the classic header does. Shared by
 * DMs, Channels and Activity so the three match.
 *
 * Floats over the screen's list rather than sitting above it, so rows scroll
 * up under it and show through its frosted background. The list keeps its
 * first row clear of it by padding its top with `useScreenHeaderHeight`, and
 * the screen wraps the list — not the header — in a `BlurTarget`.
 */
export function ScreenHeader({
  title,
  searchTab,
  background: backgroundRole = 'background',
  scrollOffset,
}: ScreenHeaderProps): ReactElement {
  const insets = useSafeAreaInsets();
  const background = useCSSVariable(cssVar(backgroundRole)) as string;
  const shadowColors = SCROLL_SHADOW.colors[useIsDark() ? 'dark' : 'light'];

  // A screen that doesn't pass an offset never scrolls under the header.
  const unscrolled = useSharedValue(0);
  const offset = scrollOffset ?? unscrolled;
  const shadowOpacity = useSharedValue(0);
  // Starts the fade only when rows cross the line, not on every scroll frame.
  useAnimatedReaction(
    () => offset.get() > SCROLL_SHADOW.showAfter,
    (isUnder, wasUnder) => {
      if (isUnder === wasUnder) return;
      const target = isUnder ? 1 : 0;
      // Already scrolled when the header mounts: show it at once.
      shadowOpacity.set(
        wasUnder === null
          ? target
          : withTiming(target, { duration: SCROLL_SHADOW.fadeDuration, easing: SHADOW_EASING }),
      );
    },
  );
  const shadowStyle = useAnimatedStyle(() => ({ opacity: shadowOpacity.get() }));

  return (
    // Takes its own touches: rows scroll under it now, and a tap on an empty
    // stretch of header must not land on the row hidden beneath.
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ChromeBlur variant='header' color={background} />
      <View
        pointerEvents='box-none'
        className='flex-row items-center justify-between px-4'
        style={styles.bar}
      >
        <View className='flex-1 flex-row items-center gap-3'>
          <AppHeader.WorkspaceSwitcher />
          <Text
            numberOfLines={1}
            className='shrink text-h2 font-spaces-semibold text-spaces-foreground'
          >
            {title}
          </Text>
        </View>
        <View className='flex-row items-center gap-4'>
          <LiveSyncStatus />
          {searchTab ? <SearchButton tab={searchTab} /> : null}
          <UserProfile />
        </View>
      </View>
      {/* Placed by the header's known height: the root's status-bar padding
          isn't counted in a percentage offset. */}
      <Animated.View
        pointerEvents='none'
        style={[styles.shadow, { top: insets.top + SCREEN_HEADER_BAR_HEIGHT }, shadowStyle]}
      >
        <LinearGradient
          colors={shadowColors}
          locations={SCROLL_SHADOW.locations}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
    </View>
  );
}

/** Opens global search, the same pushed screen the classic search bar opens. */
function SearchButton({ tab }: { tab: GlobalSearchTab }): ReactElement {
  const router = useRouter();
  const foreground = useCSSVariable('--color-spaces-foreground') as string;

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel='Search'
      hitSlop={8}
      className='items-center justify-center active:opacity-pressed'
      onPress={() => {
        void haptics.buttonTap();
        router.push({
          pathname: '/(protected)/global-search',
          params: { initialTab: tab },
        } as unknown as Href);
      }}
    >
      <Search size={ICON_SIZE.lg} color={foreground} strokeWidth={1.8} />
    </Pressable>
  );
}

/** The signed-in user's avatar. Opens Settings. */
function UserProfile(): ReactElement {
  const { user } = useAuth();
  const router = useRouter();

  const userIds = useMemo(() => (user?.user_id ? [user.user_id] : []), [user?.user_id]);

  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel='Your profile'
      hitSlop={8}
      className='items-center justify-center'
      onPress={() => {
        void haptics.buttonTap();
        router.navigate('/settings');
      }}
    >
      <View className='relative'>
        <Avatar userIds={userIds} size={AVATAR_SIZE} />
        <PresenceDot userId={userIds[0] ?? ''} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
  },
  bar: {
    height: SCREEN_HEADER_BAR_HEIGHT,
  },
  shadow: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: SCROLL_SHADOW.height,
  },
});
