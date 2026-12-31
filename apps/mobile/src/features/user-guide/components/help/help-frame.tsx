import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import type { ReactElement, ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { overflowTabRoute } from '@/src/navigation/routes';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';
import { BookOpenGlyph } from '@/src/ui/icons';

import { HELP_PADDING_BOTTOM, HELP_SCREEN_INSET_X } from './help-constants';

type HelpFrameProps = {
  title: string;
  /**
   * Show the title in the bar from the start. Off when the page opens on its
   * own large title: the bar's then comes in once that one has scrolled under.
   */
  titleAlwaysVisible?: boolean;
  /** A button back to the list of topics, for pages deeper than it. */
  onAllGuides?: () => void;
  children: ReactNode;
};

/**
 * A help page: the grey page under a glass header of back and the title, with
 * the content scrolling under the header.
 */
export function HelpFrame({
  title,
  titleAlwaysVisible = false,
  onAllGuides,
  children,
}: HelpFrameProps): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const glass = useGlassColors();
  const background = useCSSVariable(cssVar('background-secondary')) as string;
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll } = useGlassHeaderReveal(titleAlwaysVisible ? 0 : HELP_TITLE_REVEAL);

  const goBack = (): void => {
    if (router.canGoBack()) router.back();
    else router.replace(overflowTabRoute());
  };

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The header frosts the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={styles.fill}>
        <Animated.ScrollView
          onScroll={onScroll}
          keyboardShouldPersistTaps='handled'
          keyboardDismissMode='on-drag'
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingTop: headerHeight,
            paddingHorizontal: HELP_SCREEN_INSET_X,
            paddingBottom: HELP_PADDING_BOTTOM + insets.bottom,
          }}
        >
          {children}
        </Animated.ScrollView>
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={goBack}>
            <ChevronLeft size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible={titleAlwaysVisible}>{title}</GlassHeader.Title>
        {onAllGuides ? (
          <GlassHeader.Trailing>
            <GlassIconButton accessibilityLabel='All guides' onPress={onAllGuides}>
              <BookOpenGlyph size={ICON_SIZE.md} color={glass.foreground} />
            </GlassIconButton>
          </GlassHeader.Trailing>
        ) : null}
      </GlassHeader>
    </View>
  );
}

/** How far a page scrolls before its large title has gone under the bar. */
const HELP_TITLE_REVEAL = 40;

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
