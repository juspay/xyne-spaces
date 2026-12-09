import { useCallback, useEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeIn, FadeOut, useSharedValue } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { Stack } from 'expo-router';
import { ArrowLeft, EllipsisVertical, Phone, type LucideIcon } from 'lucide-react-native';
import { useCSSVariable } from 'uniwind';

import { useIsDark } from '@/src/design-system';
import { DropdownMenu } from '@/src/ui/dropdown-menu';
import { CLOSE_DURATION } from '@/src/ui/dropdown-menu/motion';
import { TAB_BAR_FADE_ALPHAS } from '@/src/features/bottom-navigation/constants';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { GLASS_BUTTON_SIZE } from '@/src/ui/glass-button';
import { GlassHeader, useGlassHeaderHeight } from '@/src/ui/glass-header';
import { withAlpha } from '@/src/utils/color';
import { haptics } from '@/src/utils/haptics';

import { FIXED_ROW_MAX_FONT_SCALE } from '../constants/interaction';
import {
  CONVERSATION_HEADER_ACTION_WIDTH,
  CONVERSATION_CHROME_COLOR,
  CONVERSATION_HEADER_BACK_SIZE,
  CONVERSATION_HEADER_FADE_HEIGHT,
  CONVERSATION_HEADER_FADE_PAST_BAR,
  CONVERSATION_HEADER_GAP,
  CONVERSATION_HEADER_GLASS_FILL,
  CONVERSATION_HEADER_GLYPH_SIZE,
  CONVERSATION_HEADER_MORPH_MS,
  CONVERSATION_HEADER_RIM,
  CONVERSATION_HEADER_TITLE_INSET,
} from '../constants/conversation';

const PART_IN = FadeIn.duration(CONVERSATION_HEADER_MORPH_MS);
const PART_OUT = FadeOut.duration(CONVERSATION_HEADER_MORPH_MS / 2);
const RADIUS = GLASS_BUTTON_SIZE / 2;
/**
 * iOS's soft scroll-edge blur at both ends of the messages: the top's is on by
 * itself, under the status bar; the bottom's is asked for, so they blur going
 * under the typing bar as they do going under the header.
 */
const SCREEN_OPTIONS = {
  scrollEdgeEffects: { top: 'soft', bottom: 'soft', left: 'automatic', right: 'automatic' },
} as const;
/** The title's capsule and row, set in by whether a face leads it. */
const TITLE_CAPSULE_STYLE = {
  avatar: titleCapsule(CONVERSATION_HEADER_TITLE_INSET.avatar),
  plain: titleCapsule(CONVERSATION_HEADER_TITLE_INSET.plain),
} as const;
const TITLE_ROW_GAP_STYLE = {
  avatar: { columnGap: CONVERSATION_HEADER_TITLE_INSET.avatar.gap },
  plain: { columnGap: CONVERSATION_HEADER_TITLE_INSET.plain.gap },
} as const;
function titleCapsule(inset: { start: number; end: number }): ViewStyle {
  return { justifyContent: 'flex-start', paddingLeft: inset.start, paddingRight: inset.end };
}

type HeaderGlassProps = {
  /** A 46 circle by default; a capsule takes its own width. */
  width?: number | '100%';
  /** Lays out what sits on the glass: centred by default. */
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
};

/**
 * The header's glass, as Telegram's chat header: the bar's glass (Liquid Glass
 * where the device draws it, frost elsewhere) 46 tall with round ends, lit by
 * Telegram's rim along its top and bottom and lifted by its shadow. It is the
 * conversation's chrome colour, nearly solid, as the typing bar's card is.
 */
export function HeaderGlass({
  width = GLASS_BUTTON_SIZE,
  style,
  children,
}: HeaderGlassProps): ReactElement {
  const rim = CONVERSATION_HEADER_RIM[useIsDark() ? 'dark' : 'light'];
  return (
    <View collapsable={false} style={[styles.glass, { width, boxShadow: rim.shadow }]}>
      <ChromeGlass radius={RADIUS} />
      <View style={[styles.glassContent, style]}>{children}</View>
    </View>
  );
}

/**
 * The glass itself, filling the surface it is laid first in: the bar's glass
 * in the conversation's chrome colour, with Telegram's rim along its top and bottom
 * (thinning to nothing round the ends). The surface draws the shadow.
 */
export function ChromeGlass({ radius }: { radius: number }): ReactElement {
  const scheme = useIsDark() ? 'dark' : 'light';
  const surface = CONVERSATION_CHROME_COLOR[scheme];
  const rim = CONVERSATION_HEADER_RIM[scheme];
  return (
    <View pointerEvents='none' style={[styles.glassFill, { borderRadius: radius }]}>
      <ChromeBlur variant='bar' color={surface} cornerRadius={radius} />
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: withAlpha(surface, CONVERSATION_HEADER_GLASS_FILL) },
        ]}
      />
      <View
        style={[
          styles.rim,
          { borderRadius: radius, borderTopColor: rim.top, borderBottomColor: rim.bottom },
        ]}
      />
    </View>
  );
}

type ConversationHeaderProps = {
  onBack: () => void;
  /** Lifts it over a list laid before it (the thread screen's). */
  zIndex?: number;
  /** The glass at the end (`ConversationHeader.Actions`); none while finding. */
  actions?: ReactNode;
  /** Between back and the actions: `ConversationHeader.Title`, or the find field. */
  children: ReactNode;
};

/**
 * The conversation and thread headers, on Settings' `GlassHeader`: a glass back
 * button, a glass capsule holding the title (or the find field, which widens
 * into the actions' place), and a capsule of actions, over Telegram's chat
 * fade: the messages fade out under it into the screen's colour, never quite
 * gone, and only the glass blurs them, so the list pads its content by
 * `useGlassHeaderHeight()`. On Android the glass shows only what sits in a
 * `BlurTarget`: the list sits in one, this header outside it.
 */
function ConversationHeaderRoot({
  onBack,
  zIndex,
  actions,
  children,
}: ConversationHeaderProps): ReactElement {
  const foreground = useCSSVariable('--color-spaces-foreground') as string;
  const background = useCSSVariable('--color-spaces-background') as string;
  // The bar's own backdrop stays out: the fade below stands in for it.
  const hidden = useSharedValue(0);
  // Telegram's fade zone: the status bar and the bar, and 1 past it.
  const height = useGlassHeaderHeight() + CONVERSATION_HEADER_FADE_PAST_BAR;
  return (
    // Holds the header's own height so its buttons take touches on Android.
    <View pointerEvents='box-none' style={[styles.root, { height, zIndex }]}>
      <Stack.Screen options={SCREEN_OPTIONS} />
      <ChromeFade edge='top' />
      <GlassHeader reveal={hidden} backgroundColor={background}>
        <GlassHeader.Leading>
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Back'
            onPressIn={() => void haptics.buttonTap()}
            onPress={onBack}
            hitSlop={4}
          >
            {({ pressed }) => (
              // Only the arrow dims: iOS draws its glass wrong under a fade.
              <HeaderGlass>
                <View style={pressed && styles.pressed}>
                  <ArrowLeft size={CONVERSATION_HEADER_BACK_SIZE} color={foreground} />
                </View>
              </HeaderGlass>
            )}
          </Pressable>
        </GlassHeader.Leading>
        {/* No layout transition here: iOS stops drawing the glass of a view it moves. */}
        <View style={styles.middle}>{children}</View>
        {actions ? (
          <Animated.View entering={PART_IN} exiting={PART_OUT} style={styles.end}>
            {actions}
          </Animated.View>
        ) : null}
      </GlassHeader>
    </View>
  );
}

type GradientColors = readonly [string, string, ...string[]];

/**
 * Telegram's chat fade (`ChatActivityFadeView`, over a plain background),
 * filling what it sits in: the screen's colour, clear at the edge facing the
 * messages and building over `CONVERSATION_HEADER_FADE_HEIGHT` through its alphas
 * (the navigation bar's, which came from it), then holding the strongest to
 * the screen's edge. Never opaque. The header's runs to the top; the typing
 * bar's, the same upside down, to the bottom.
 */
export function ChromeFade({ edge }: { edge: 'top' | 'bottom' }): ReactElement {
  const background = useCSSVariable('--color-spaces-background') as string;
  const colors = useMemo(() => {
    const rising = TAB_BAR_FADE_ALPHAS.map(alpha => withAlpha(background, alpha));
    return (edge === 'top' ? rising.reverse() : rising) as unknown as GradientColors;
  }, [background, edge]);
  const hold = (
    <View
      style={[styles.fadeHold, { backgroundColor: colors[edge === 'top' ? 0 : colors.length - 1] }]}
    />
  );
  return (
    <View pointerEvents='none' style={StyleSheet.absoluteFill}>
      {edge === 'top' ? hold : null}
      <LinearGradient colors={colors} style={styles.fadeRamp} />
      {edge === 'bottom' ? hold : null}
    </View>
  );
}

type ConversationHeaderTitleProps = {
  title: string;
  subtitle?: string | null | undefined;
  /** A face filling the capsule's start, round inside its round end (`CONVERSATION_HEADER_AVATAR_SIZE`). */
  avatar?: ReactNode;
  /** Before the words instead of a face: faces or an icon, set further in. */
  leading?: ReactNode;
  accessibilityLabel: string;
  onPress: () => void;
  /** Stands in for the words while they load. */
  placeholder?: ReactNode;
};

/**
 * The title's capsule, Telegram's in glass mode: a button that opens what the
 * conversation is about, filling the room between back and the actions.
 */
function ConversationHeaderTitle({
  title,
  subtitle,
  avatar,
  leading,
  accessibilityLabel,
  onPress,
  placeholder,
}: ConversationHeaderTitleProps): ReactElement {
  const kind = avatar ? 'avatar' : 'plain';
  return (
    <Animated.View entering={PART_IN}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
      >
        {({ pressed }) => (
          <HeaderGlass width='100%' style={TITLE_CAPSULE_STYLE[kind]}>
            {/* Only the words dim on press: the glass under them stays whole. */}
            <View style={[styles.titleRow, TITLE_ROW_GAP_STYLE[kind], pressed && styles.pressed]}>
              {placeholder ?? (
                <>
                  {avatar ?? leading}
                  <View className='min-w-0 shrink'>
                    <Text
                      className='text-[17.5px] font-medium leading-[22px] text-spaces-foreground'
                      numberOfLines={1}
                      maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
                    >
                      {title}
                    </Text>
                    {subtitle ? (
                      <Text
                        className='text-[13.5px] leading-[18px] text-spaces-subtle'
                        numberOfLines={1}
                        maxFontSizeMultiplier={FIXED_ROW_MAX_FONT_SCALE}
                      >
                        {subtitle}
                      </Text>
                    ) : null}
                  </View>
                </>
              )}
            </View>
          </HeaderGlass>
        )}
      </Pressable>
    </Animated.View>
  );
}

/** One row of the "⋮" menu. */
export type ConversationHeaderMenuItem = {
  id: string;
  label: string;
  icon: LucideIcon | ((props: { size?: number; color?: string }) => ReactElement);
  disabled?: boolean;
  onSelect: () => void;
};

type ConversationHeaderActionsProps = {
  onCall: () => void;
  /** The "⋮" menu's groups, a separator between each. */
  menu: readonly (readonly ConversationHeaderMenuItem[])[];
  menuLabel: string;
};

/** Call and "⋮" on one capsule of glass; "⋮" grows the shared dropdown, in the header's glass. */
function ConversationHeaderActions({
  onCall,
  menu,
  menuLabel,
}: ConversationHeaderActionsProps): ReactElement {
  const foreground = useCSSVariable('--color-spaces-foreground') as string;
  const isDark = useIsDark();
  const groups = menu.filter(group => group.length > 0);
  // A choice runs once the menu has poured back into "⋮", so a tray it opens
  // (tags, context, the call tray) does not rise over the closing menu.
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => (): void => clearTimeout(pending.current), []);
  const runAfterClose = useCallback((action: () => void): void => {
    clearTimeout(pending.current);
    pending.current = setTimeout(action, CLOSE_DURATION * 1000);
  }, []);
  return (
    <HeaderGlass width={2 * CONVERSATION_HEADER_ACTION_WIDTH}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel='Call'
        onPressIn={() => void haptics.buttonTap()}
        onPress={onCall}
        hitSlop={4}
        className='items-center justify-center active:opacity-60'
        style={styles.slot}
      >
        <Phone size={CONVERSATION_HEADER_GLYPH_SIZE} color={foreground} />
      </Pressable>
      <DropdownMenu>
        <DropdownMenu.Trigger
          accessibilityLabel={menuLabel}
          glass={false}
          width={CONVERSATION_HEADER_ACTION_WIDTH}
        >
          <EllipsisVertical size={CONVERSATION_HEADER_GLYPH_SIZE} color={foreground} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          tint={{
            color: CONVERSATION_CHROME_COLOR[isDark ? 'dark' : 'light'],
            alpha: CONVERSATION_HEADER_GLASS_FILL,
          }}
        >
          {groups.flatMap((group, index) => [
            ...(index > 0 ? [<DropdownMenu.Separator key={`separator-${index}`} />] : []),
            ...group.map(item => (
              <DropdownMenu.Item
                key={item.id}
                icon={item.icon}
                disabled={item.disabled === true}
                onSelect={() => runAfterClose(item.onSelect)}
              >
                {item.label}
              </DropdownMenu.Item>
            )),
          ])}
        </DropdownMenu.Content>
      </DropdownMenu>
    </HeaderGlass>
  );
}

export const ConversationHeader = Object.assign(ConversationHeaderRoot, {
  Title: ConversationHeaderTitle,
  Actions: ConversationHeaderActions,
});

const styles = StyleSheet.create({
  root: { position: 'absolute', top: 0, left: 0, right: 0 },
  fadeHold: { flex: 1 },
  fadeRamp: { height: CONVERSATION_HEADER_FADE_HEIGHT },
  glass: { height: GLASS_BUTTON_SIZE, borderRadius: RADIUS },
  glassFill: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  // Top and bottom only, so it thins to nothing round the ends, as Telegram's rim.
  rim: {
    ...StyleSheet.absoluteFill,
    borderTopWidth: CONVERSATION_HEADER_RIM.width,
    borderBottomWidth: CONVERSATION_HEADER_RIM.width,
  },
  glassContent: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  // Without actions the field runs to the bar's edge inset, as back does on the left.
  middle: { flex: 1, minWidth: 0, marginLeft: CONVERSATION_HEADER_GAP },
  end: { marginLeft: CONVERSATION_HEADER_GAP },
  titleRow: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  pressed: { opacity: 0.6 },
  slot: { width: CONVERSATION_HEADER_ACTION_WIDTH, height: GLASS_BUTTON_SIZE },
});
