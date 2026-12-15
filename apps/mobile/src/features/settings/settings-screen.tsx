import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  StyleSheet,
  View,
  type RefreshControlProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, { type ScrollHandlerProcessed } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { Check, ChevronLeft } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { cssVar } from '@/src/design-system';
import { BlurTarget } from '@/src/ui/chrome-blur';
import { GlassIconButton, useGlassColors } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight, useGlassHeaderReveal } from '@/src/ui/glass-header';

import { SETTINGS_PAGE_PADDING_X } from './constants';

type SettingsScreenProps = {
  title: string;
  children: ReactNode;
  /** Buttons at the header's end, such as a `DropdownMenu`. */
  trailing?: ReactNode;
  /**
   * `scroll` (the default) lays the content in a scroll view under the header.
   * `fixed` lays it in a plain view below the header, for content that doesn't scroll.
   * `list` lays it full-bleed, for a screen with its own list: the list takes
   * its scroll handler and top inset from `useSettingsScreenScroll`.
   */
  layout?: 'scroll' | 'fixed' | 'list';
  /**
   * For the `scroll` layout. Its sides and bottom are padded already; a
   * `paddingTop` here is added below the header rather than replacing the room for it.
   */
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** For the `scroll` layout: pull to refresh. */
  refreshControl?: ReactElement<RefreshControlProps>;
  /**
   * Bring the title and the frosted band in only once the content's own
   * heading has gone under the header: for a page that opens with a name or a
   * photo. The page sets where with `setRevealOffset` from `useSettingsScreenScroll`.
   */
  revealTitleOnScroll?: boolean;
};

type SettingsScreenScroll = {
  /** Put on the screen's Reanimated list, so the header frosts what scrolls under it. */
  onScroll: ScrollHandlerProcessed<Record<string, unknown>>;
  /** Pad the list's content by this at the top, so it starts below the header. */
  contentTop: number;
  /** …and by this at the bottom, so it clears the home indicator. */
  contentBottom: number;
  /** With `revealTitleOnScroll`: the scroll offset past which the title comes in. */
  setRevealOffset: (offset: number) => void;
};

const SettingsScreenScrollContext = createContext<SettingsScreenScroll | null>(null);

type SaveAction = { label: string; onPress: () => void };

const SaveActionContext = createContext<((action: SaveAction | null) => void) | null>(null);

/**
 * Puts a save button (a glass check) in the header while there is something
 * to save: pass the save to show it, `null` to take it away. It replaces the
 * header's own `trailing` while it shows.
 */
export function useSettingsSaveButton(label: string, onSave: (() => void) | null): void {
  const setSaveAction = useContext(SaveActionContext);
  if (!setSaveAction) throw new Error('useSettingsSaveButton must be used inside <SettingsScreen>');

  // The latest save, for the button to call; it changes with every keystroke,
  // and the header needn't hear about that.
  const latestSave = useRef(onSave);
  useEffect(() => {
    latestSave.current = onSave;
  });

  const visible = onSave !== null;
  useEffect(() => {
    if (!visible) return;
    setSaveAction({ label, onPress: () => latestSave.current?.() });
    return (): void => setSaveAction(null);
  }, [label, setSaveAction, visible]);
}

/** For a `layout='list'` screen's own list. */
export function useSettingsScreenScroll(): SettingsScreenScroll {
  const scroll = useContext(SettingsScreenScrollContext);
  if (!scroll) throw new Error('useSettingsScreenScroll must be used inside <SettingsScreen>');
  return scroll;
}

/**
 * A screen under Settings: the floating glass header with a back button and
 * the title, over content that starts below it. The header frosts the content
 * as soon as it scrolls under.
 */
export function SettingsScreen({
  title,
  children,
  trailing,
  layout = 'scroll',
  contentContainerStyle,
  refreshControl,
  revealTitleOnScroll = false,
}: SettingsScreenProps): ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const headerHeight = useGlassHeaderHeight();
  const { reveal, onScroll, setRevealOffset } = useGlassHeaderReveal(
    revealTitleOnScroll ? Number.POSITIVE_INFINITY : 0,
  );
  const background = useCSSVariable(cssVar('background-secondary')) as string;
  const glass = useGlassColors();

  const [saveAction, setSaveAction] = useState<SaveAction | null>(null);
  const contentBottom = insets.bottom + 28;
  const { paddingTop: extraTop, ...contentStyle } = StyleSheet.flatten(contentContainerStyle) ?? {};
  const scroll = useMemo<SettingsScreenScroll>(
    () => ({ onScroll, contentTop: headerHeight, contentBottom, setRevealOffset }),
    [onScroll, headerHeight, contentBottom, setRevealOffset],
  );

  return (
    <View style={{ flex: 1, backgroundColor: background }}>
      <Stack.Screen
        options={{ headerShown: false, contentStyle: { backgroundColor: background } }}
      />

      {/* The header blurs the content, so the content sits in a target and the header outside it. */}
      <SaveActionContext.Provider value={setSaveAction}>
        <BlurTarget style={{ flex: 1 }}>
          {layout === 'scroll' ? (
            <Animated.ScrollView
              onScroll={onScroll}
              refreshControl={refreshControl}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps='handled'
              contentContainerStyle={[
                {
                  paddingHorizontal: SETTINGS_PAGE_PADDING_X,
                  paddingTop: headerHeight + (typeof extraTop === 'number' ? extraTop : 0),
                  paddingBottom: contentBottom,
                },
                contentStyle,
              ]}
            >
              {children}
            </Animated.ScrollView>
          ) : layout === 'fixed' ? (
            <View
              style={{
                flex: 1,
                paddingHorizontal: SETTINGS_PAGE_PADDING_X,
                paddingTop: headerHeight,
                paddingBottom: contentBottom,
              }}
            >
              {children}
            </View>
          ) : (
            <SettingsScreenScrollContext.Provider value={scroll}>
              {children}
            </SettingsScreenScrollContext.Provider>
          )}
        </BlurTarget>
      </SaveActionContext.Provider>

      <GlassHeader reveal={reveal} backgroundColor={background}>
        <GlassHeader.Leading>
          <GlassIconButton accessibilityLabel='Back' onPress={() => router.back()}>
            <ChevronLeft size={24} color={glass.foreground} strokeWidth={2.2} />
          </GlassIconButton>
        </GlassHeader.Leading>
        <GlassHeader.Title alwaysVisible={!revealTitleOnScroll}>{title}</GlassHeader.Title>
        {saveAction ? (
          <GlassHeader.Trailing>
            <GlassIconButton accessibilityLabel={saveAction.label} onPress={saveAction.onPress}>
              <Check size={24} color={glass.foreground} strokeWidth={2.4} />
            </GlassIconButton>
          </GlassHeader.Trailing>
        ) : trailing ? (
          <GlassHeader.Trailing>{trailing}</GlassHeader.Trailing>
        ) : null}
      </GlassHeader>
    </View>
  );
}
