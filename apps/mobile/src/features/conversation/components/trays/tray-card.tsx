import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ComponentRef,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { X } from 'lucide-react-native';
import {
  AccessibilityInfo,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type HostInstance,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import { useKeyboardState, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedRef,
  useAnimatedStyle,
  useDerivedValue,
  useScrollOffset,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useCSSVariable } from 'uniwind';

import {
  TRAY_BODY_PADDING_TOP,
  TRAY_BODY_PADDING_X,
  TRAY_BOTTOM_GAP,
  TRAY_CLOSE_ICON_SIZE,
  TRAY_CLOSE_SIZE,
  TRAY_DRAG_ACTIVATION,
  TRAY_HEADER_GAP,
  TRAY_HEADER_HEIGHT,
  TRAY_HEADER_PADDING_BOTTOM,
  TRAY_HEADER_PADDING_LEFT,
  TRAY_HEADER_PADDING_RIGHT,
  TRAY_HEADER_PADDING_TOP,
  TRAY_LAST_SECTION_RADIUS,
  TRAY_MOTION_MS,
  TRAY_PADDING_BOTTOM,
  TRAY_RADIUS,
  TRAY_SECTION_GAP,
  TRAY_SECTION_RADIUS,
  TRAY_SHADOW,
  TRAY_SIDE_INSET,
  TRAY_TOP_GAP,
} from '../../constants/trays';
import { floatingCardBottom, trayDragCloses } from '../../model/floating-card';
import { trayOpened } from '../../model/open-trays';
import { colorOf } from '../../model/token-color';
import { ConversationOverlayLayer } from '../conversation-overlay-layer';
import { ConversationScrim } from '../conversation-scrim';
import { IconButton } from '../icon-button';

const MOTION = {
  duration: TRAY_MOTION_MS,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;

/** A tray card's slide, which its owner drives to put the card away before acting. */
type TrayCardMotion = Readonly<{
  /** 0 hidden, 1 up. */
  progress: SharedValue<number>;
  /** Slides the card away; resolves once it is gone. Later calls get the same promise. */
  hide: () => Promise<void>;
  /** Whether `hide` has been called. */
  isHiding: () => boolean;
}>;

export function useTrayCardMotion(): TrayCardMotion {
  const progress = useSharedValue(0);
  const hiding = useRef<Promise<void> | null>(null);

  const hide = useCallback((): Promise<void> => {
    hiding.current ??= new Promise<void>(resolve => {
      progress.set(withTiming(0, MOTION, () => scheduleOnRN(resolve)));
    });
    return hiding.current;
  }, [progress]);
  const isHiding = useCallback((): boolean => hiding.current !== null, []);

  return useMemo(() => ({ progress, hide, isHiding }), [hide, isHiding, progress]);
}

/**
 * The card slides away before the owner forgets it, on dismiss and after a
 * choice alike; a second close while it goes is the first one again, so the
 * owner hears once. The keyboard goes down with it.
 */
export function useTrayClose(
  onClosed: () => void,
  /** For a tray with a text field: its keyboard goes down with it. */
  { hidesKeyboard = false }: { hidesKeyboard?: boolean } = {},
): {
  motion: TrayCardMotion;
  /** Resolves once the owner has been told. */
  close: () => Promise<void>;
  /** `close`, for a handler that wants nothing back. */
  dismiss: () => void;
} {
  const motion = useTrayCardMotion();
  const closing = useRef<Promise<void> | null>(null);
  const close = useCallback((): Promise<void> => {
    if (hidesKeyboard) Keyboard.dismiss();
    closing.current ??= motion.hide().then(onClosed);
    return closing.current;
  }, [hidesKeyboard, motion, onClosed]);
  const dismiss = useCallback((): void => void close(), [close]);
  return { motion, close, dismiss };
}

/** Where a tray card floats and how it pads what it holds. */
export type TrayCardLook = Readonly<{
  /** From the screen's sides. */
  sideInset: number;
  /** The least room left above the card, below the status bar. */
  topGap: number;
  /** Above the screen bottom. */
  bottomGap: number;
  radius: number;
  /** Padding and gaps inside the card, around the header and the body. */
  inner: ViewStyle;
  /** Around the scrolling body's content. */
  bodyContent?: ViewStyle | undefined;
}>;

/** The "+" tray's look, which the schedule tray shares. */
const PLUS_TRAY_LOOK: TrayCardLook = {
  sideInset: TRAY_SIDE_INSET,
  topGap: TRAY_TOP_GAP,
  bottomGap: TRAY_BOTTOM_GAP,
  radius: TRAY_RADIUS,
  inner: { paddingBottom: TRAY_PADDING_BOTTOM },
  bodyContent: {
    paddingTop: TRAY_BODY_PADDING_TOP,
    paddingHorizontal: TRAY_BODY_PADDING_X,
    rowGap: TRAY_SECTION_GAP,
  },
};

type TrayCardHeader =
  | {
      /** Drawn as the tray header, with a close plate; screen readers start on it. */
      title: string;
      header?: never;
      focusRef?: never;
    }
  | {
      title?: never;
      /** The card's own header, above the body. */
      header: ReactNode;
      /** Where screen readers start once the card is up, inside `header`. */
      focusRef: RefObject<HostInstance | null>;
    };

type TrayCardProps = TrayCardHeader & {
  motion: TrayCardMotion;
  /** The scrim, the close plate, back, Escape or a drag down. */
  onDismiss: () => void;
  /** Off while the body holds something that turns on vertical drags. On by default. */
  dragToClose?: boolean;
  /** The "+" tray's by default. */
  look?: TrayCardLook;
  /** Rides above the keyboard, for a body with a text field. Off by default. */
  avoidKeyboard?: boolean;
  /** Below the scrolling body, always in view: a step's commit button. */
  footer?: ReactNode;
  /** The body: section cards, 10 apart, scrolling when they outgrow the screen. */
  children: ReactNode;
};

/**
 * The conversation's floating tray (Figma "Plus tray"): a card over the screen and the
 * typing bar on a scrim, with a header over a scrolling body. It slides up as
 * the scrim fades in, then moves screen readers to its title (or `focusRef`);
 * dismissing is left to the owner, which hides `motion` first.
 */
export function TrayCard({
  motion,
  title,
  header,
  focusRef,
  onDismiss,
  dragToClose = true,
  look = PLUS_TRAY_LOOK,
  avoidKeyboard = false,
  footer,
  children,
}: TrayCardProps): ReactElement {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { progress, isHiding } = motion;

  const titleRef = useRef<ComponentRef<typeof Text>>(null);
  const focusTarget = focusRef ?? titleRef;
  const opened = useRef(false);
  // Off-screen until the card has been measured.
  const hiddenOffset = useSharedValue(windowHeight);
  const dragY = useSharedValue(0);
  const dragOrigin = useSharedValue(0);
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollOffset = useScrollOffset(scrollRef);
  const keyboard = useReanimatedKeyboardAnimation();
  // The keyboard's settled height, which changes once per show or hide, not per frame.
  const keyboardHeight = useKeyboardState(state => (avoidKeyboard ? state.height : 0));

  // Android's portal draws the card beside the app, which hides itself from screen readers meanwhile.
  useEffect(() => (Platform.OS === 'android' ? trayOpened() : undefined), []);

  const bottom = floatingCardBottom(look.bottomGap, insets.bottom, Platform.OS === 'android');
  const frameStyle = useMemo(
    () => [
      styles.frame,
      {
        paddingHorizontal: look.sideInset,
        paddingTop: insets.top + look.topGap,
        paddingBottom: bottom,
      },
    ],
    [bottom, insets.top, look.sideInset, look.topGap],
  );
  // How much higher the card stands for the keyboard than over the screen bottom:
  // the card slides up by it (a transform), and is capped (a top margin, under
  // flex-end) by its settled value so it still fits above the keyboard.
  const keyboardLift = useDerivedValue(() =>
    avoidKeyboard ? Math.max(0, -keyboard.height.get() + look.bottomGap - bottom) : 0,
  );
  const keyboardRoom = Math.max(0, keyboardHeight + look.bottomGap - bottom);
  const cardFrameStyle = useMemo(
    () => ({ borderRadius: look.radius, marginTop: keyboardRoom }),
    [keyboardRoom, look.radius],
  );
  const radiusStyle = useMemo(() => ({ borderRadius: look.radius }), [look.radius]);

  const focusTitle = useCallback((): void => {
    const node = focusTarget.current;
    if (node !== null) AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
  }, [focusTarget]);

  const handleCardLayout = useCallback(
    (event: LayoutChangeEvent): void => {
      hiddenOffset.set(event.nativeEvent.layout.height + bottom);
      if (opened.current || isHiding()) return;
      opened.current = true;
      progress.set(
        withTiming(1, MOTION, finished => {
          if (finished) scheduleOnRN(focusTitle);
        }),
      );
    },
    [bottom, focusTitle, hiddenOffset, isHiding, progress],
  );

  const gestures = useMemo(() => {
    const scroll = Gesture.Native();
    const drag = Gesture.Pan()
      .enabled(dragToClose)
      .activeOffsetY(TRAY_DRAG_ACTIVATION)
      .failOffsetY(-TRAY_DRAG_ACTIVATION)
      .simultaneousWithExternalGesture(scroll)
      .onStart(() => {
        dragOrigin.set(0);
      })
      .onUpdate(event => {
        // While the rows are scrolled, the drag scrolls them back first.
        if (scrollOffset.get() > 0) {
          dragOrigin.set(event.translationY);
          return;
        }
        dragY.set(Math.max(0, event.translationY - dragOrigin.get()));
      })
      .onEnd((event, success) => {
        if (success && trayDragCloses(dragY.get(), event.velocityY)) {
          scheduleOnRN(onDismiss);
          return;
        }
        dragY.set(withTiming(0, MOTION));
      });
    return { scroll, drag };
  }, [dragOrigin, dragToClose, dragY, onDismiss, scrollOffset]);

  const cardStyle = useAnimatedStyle(() => {
    const lift = keyboardLift.get();
    return {
      transform: [
        { translateY: (1 - progress.get()) * (hiddenOffset.get() + lift) - lift + dragY.get() },
      ],
    };
  });
  const scrimStyle = useAnimatedStyle(() => ({
    opacity: progress.get() * (1 - Math.min(1, dragY.get() / hiddenOffset.get())),
  }));

  return (
    <ConversationOverlayLayer android='portal' onRequestClose={onDismiss}>
      <GestureHandlerRootView style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, scrimStyle]}>
          <ConversationScrim label='Close' onPress={onDismiss} />
        </Animated.View>
        <View style={frameStyle} pointerEvents='box-none'>
          <GestureDetector gesture={gestures.drag}>
            <Animated.View
              className='bg-spaces-surface-raised'
              style={[styles.card, cardFrameStyle, cardStyle]}
              onLayout={handleCardLayout}
              accessibilityViewIsModal
              onAccessibilityEscape={onDismiss}
            >
              {/* A separate clip, because clipping the shadowed view would clip its shadow on iOS. */}
              <View style={[styles.clip, radiusStyle, look.inner]}>
                {title === undefined ? (
                  header
                ) : (
                  <TrayHeader title={title} titleRef={titleRef} onClose={onDismiss} />
                )}
                <GestureDetector gesture={gestures.scroll}>
                  <Animated.ScrollView
                    ref={scrollRef}
                    bounces={false}
                    overScrollMode='never'
                    keyboardShouldPersistTaps='handled'
                    style={styles.body}
                    contentContainerStyle={look.bodyContent}
                  >
                    {children}
                  </Animated.ScrollView>
                </GestureDetector>
                {footer === undefined ? null : <View style={styles.footer}>{footer}</View>}
              </View>
            </Animated.View>
          </GestureDetector>
        </View>
      </GestureHandlerRootView>
    </ConversationOverlayLayer>
  );
}

type TrayHeaderProps = {
  title: string;
  /** The title, where screen readers start once the tray is up. */
  titleRef: RefObject<ComponentRef<typeof Text> | null>;
  onClose: () => void;
};

/** Figma "Filter / Tray header": the title and a close plate, no divider. */
function TrayHeader({ title, titleRef, onClose }: TrayHeaderProps): ReactElement {
  const foreground = colorOf(useCSSVariable('--color-spaces-foreground'));

  return (
    <View className='flex-row items-center' style={styles.header}>
      <Text
        ref={titleRef}
        accessibilityRole='header'
        numberOfLines={1}
        className='min-w-0 flex-1 text-[16px] font-medium leading-[20px] text-spaces-foreground'
      >
        {title}
      </Text>
      <IconButton
        label='Close'
        size={TRAY_CLOSE_SIZE}
        onPress={onClose}
        className='bg-spaces-surface'
      >
        <X size={TRAY_CLOSE_ICON_SIZE} color={foreground} />
      </IconButton>
    </View>
  );
}

type TrayCardSectionProps = {
  /** The bottom card, whose lower corners follow the tray's. */
  last: boolean;
  children: ReactNode;
};

/** One of the tray's section cards: rows on the surface, radius 16. */
export function TrayCardSection({ last, children }: TrayCardSectionProps): ReactElement {
  return (
    <View
      className='overflow-hidden bg-spaces-surface'
      style={last ? styles.lastSection : styles.section}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end' },
  card: { flexShrink: 1, ...TRAY_SHADOW },
  clip: { flexShrink: 1, overflow: 'hidden' },
  header: {
    minHeight: TRAY_HEADER_HEIGHT,
    paddingTop: TRAY_HEADER_PADDING_TOP,
    paddingBottom: TRAY_HEADER_PADDING_BOTTOM,
    paddingLeft: TRAY_HEADER_PADDING_LEFT,
    paddingRight: TRAY_HEADER_PADDING_RIGHT,
    columnGap: TRAY_HEADER_GAP,
  },
  body: { flexGrow: 0, flexShrink: 1 },
  footer: { paddingTop: TRAY_SECTION_GAP, paddingHorizontal: TRAY_BODY_PADDING_X },
  section: { borderRadius: TRAY_SECTION_RADIUS },
  lastSection: {
    borderTopLeftRadius: TRAY_SECTION_RADIUS,
    borderTopRightRadius: TRAY_SECTION_RADIUS,
    borderBottomLeftRadius: TRAY_LAST_SECTION_RADIUS,
    borderBottomRightRadius: TRAY_LAST_SECTION_RADIUS,
  },
});
