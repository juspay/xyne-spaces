import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { useCallback, useState, type ReactElement, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useComposedEventHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { ICON_SIZE, cssVar } from '@/src/design-system';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';

import {
  CHANNEL_INFO_CARD_INSET_X,
  CHANNEL_INFO_PADDING_BOTTOM,
} from '../../constants/channel-info';
import type { ListPageProps } from './use-page-limit';

/** How close to the end the scroll gets before the list draws more. */
const NEAR_END = 800;

type ListScreenProps = {
  title: string;
  /** The list, given the conversation and when to draw more. */
  children: (page: ListPageProps) => ReactNode;
};

/**
 * A screen of something a conversation holds, opened from its info screen:
 * the info screen's grey with white cards, under a glass header of back and
 * the title. A long list draws a batch at a time as the scroll nears its end.
 */
export function ListScreen({ title, children }: ListScreenProps): ReactElement {
  const { channelId = '' } = useLocalSearchParams<{ channelId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const glass = useGlassColors();
  const background = useCSSVariable(cssVar('background-secondary')) as string;
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll: onRevealScroll } = useGlassHeaderReveal(0);

  const [endToken, setEndToken] = useState(0);
  const onNearEnd = useCallback(() => setEndToken(token => token + 1), []);
  // Latched here, on the UI thread, so one approach asks once.
  const nearEnd = useSharedValue(false);
  const onEndScroll = useAnimatedScrollHandler({
    onScroll: event => {
      const left =
        event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y;
      if (left < NEAR_END && !nearEnd.get()) {
        nearEnd.set(true);
        scheduleOnRN(onNearEnd);
      } else if (left > NEAR_END * 2 && nearEnd.get()) {
        nearEnd.set(false);
      }
    },
  });
  const onScroll = useComposedEventHandler([onRevealScroll, onEndScroll]);

  return (
    <View style={[styles.fill, { backgroundColor: background }]}>
      {/* The header frosts the content, so the content sits in a target and the header outside it. */}
      <BlurTarget style={styles.fill}>
        <Animated.ScrollView
          onScroll={onScroll}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: headerHeight,
            paddingHorizontal: CHANNEL_INFO_CARD_INSET_X,
            paddingBottom: CHANNEL_INFO_PADDING_BOTTOM + insets.bottom,
          }}
        >
          {children({ channelId, endToken })}
        </Animated.ScrollView>
      </BlurTarget>

      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={ICON_SIZE.lg} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible>{title}</GlassHeader.Title>
      </GlassHeader>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
