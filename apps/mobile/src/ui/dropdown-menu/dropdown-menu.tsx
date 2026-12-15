import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { PRESSED_SCALE } from '@/src/design-system';
import { useCloseOnScreenBlur } from '@/src/hooks/useCloseOnScreenBlur';
import { GLASS_BUTTON_SIZE, GlassButtonSurface } from '@/src/ui/glass-button';
import { haptics } from '@/src/utils/haptics';

import { MENU_LONG_PRESS_MS } from './constants';
import {
  DropdownMenuProvider,
  useDropdownMenu,
  type DropdownMenuState,
  type ItemSpan,
  type MenuMotion,
  type MenuPhase,
  type MenuSession,
} from './context';
import {
  CLOSE_DURATION,
  glassHandedOver,
  menuHeightAt,
  menuWidthAt,
  OPEN_DURATION,
  settleWobbleAt,
} from './motion';
import type { MenuPlacement, Rect } from './placement';

const ZERO_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 };

const OPEN_CLOCK = { duration: OPEN_DURATION * 1000, easing: Easing.linear };
const CLOSE_CLOCK = { duration: CLOSE_DURATION * 1000, easing: Easing.linear };

const PRESS_SPRING = { damping: 18, stiffness: 320, mass: 0.6 } as const;

function useMenuMotion(): MenuMotion {
  const clock = useSharedValue(0);
  const opening = useSharedValue(false);
  const from = useSharedValue(0);
  const active = useSharedValue(0);
  const startRect = useSharedValue(ZERO_RECT);
  const endRect = useSharedValue(ZERO_RECT);
  const highlighted = useSharedValue('');
  const itemSpans = useSharedValue<Record<string, ItemSpan>>({});

  const width = useDerivedValue(() => menuWidthAt(clock.get(), opening.get(), from.get()));
  const height = useDerivedValue(() => menuHeightAt(clock.get(), opening.get(), from.get()));
  const wobble = useDerivedValue(() => settleWobbleAt(clock.get(), opening.get(), from.get()));

  return useMemo(
    () => ({
      clock,
      opening,
      from,
      active,
      startRect,
      endRect,
      highlighted,
      itemSpans,
      width,
      height,
      wobble,
    }),
    [
      clock,
      opening,
      from,
      active,
      startRect,
      endRect,
      highlighted,
      itemSpans,
      width,
      height,
      wobble,
    ],
  );
}

type DropdownMenuProps = {
  children: ReactNode;
  /** Told when the menu opens, and when it starts to close. */
  onOpenChange?: (open: boolean) => void;
};

/**
 * A menu that grows out of its trigger: the trigger's glass stretches into the
 * menu, the width leading and the height following, each with a small spring
 * overshoot, while the trigger's icon fades out inside it and the rows fade in.
 * Closing pours the menu back into the trigger, which settles with a squash.
 *
 * Holding the trigger opens it too; drag onto a row and let go to pick it.
 *
 * ```tsx
 * <DropdownMenu>
 *   <DropdownMenu.Trigger accessibilityLabel='More'>
 *     <EllipsisVertical size={ICON_SIZE.lg} color={foreground} />
 *   </DropdownMenu.Trigger>
 *   <DropdownMenu.Content>
 *     <DropdownMenu.Item icon={Share} onSelect={share}>Share</DropdownMenu.Item>
 *     <DropdownMenu.Separator />
 *     <DropdownMenu.Item icon={Trash} destructive onSelect={remove}>Delete</DropdownMenu.Item>
 *   </DropdownMenu.Content>
 * </DropdownMenu>
 * ```
 *
 * On Android the glass and the frost show only what sits in a `BlurTarget`.
 */
function DropdownMenuRoot({ children, onOpenChange }: DropdownMenuProps): ReactElement {
  const motion = useMenuMotion();
  const [phase, setPhase] = useState<MenuPhase>('closed');
  const [session, setSession] = useState<MenuSession | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const itemActions = useRef(new Map<string, () => void>());
  /**
   * Counts opens and closes. A close's end is reported from the UI thread a
   * moment after it happens; a tap in that moment reopens the menu, and the
   * late report must not then tear down the menu it reopened, leaving the
   * trigger hidden under a menu that is no longer there.
   */
  const turn = useRef(0);
  /** Whether the latest open or close was an open; a menu that measures itself late starts only then. */
  const isOpening = useRef(false);

  const unmount = useCallback(() => {
    setSession(null);
    setPlacement(null);
    setPhase('closed');
  }, []);

  /** The end of the close numbered `closeTurn`, unless something has happened since. */
  const finishClose = useCallback(
    (closeTurn: number) => {
      if (closeTurn === turn.current) unmount();
    },
    [unmount],
  );

  const runOpen = useCallback(() => {
    const { clock, opening, from, active, width, height, highlighted } = motion;
    scheduleOnUI(() => {
      from.set(Math.min(1, Math.max(width.get(), height.get())));
      opening.set(true);
      highlighted.set('');
      active.set(1);
      clock.set(0);
      clock.set(withTiming(OPEN_DURATION, OPEN_CLOCK));
    });
  }, [motion]);

  const open = useCallback(
    (trigger: Rect, icon: ReactNode) => {
      turn.current += 1;
      isOpening.current = true;
      setPhase('open');
      onOpenChange?.(true);
      if (session) {
        // Still closing: turn round from wherever it has got to.
        runOpen();
        return;
      }
      motion.startRect.set(trigger);
      setSession({ trigger, icon });
    },
    [motion, onOpenChange, runOpen, session],
  );

  const begin = useCallback(
    (next: MenuPlacement) => {
      motion.endRect.set(next.rect);
      setPlacement(next);
      if (isOpening.current) runOpen();
    },
    [motion, runOpen],
  );

  const close = useCallback(() => {
    if (phase !== 'open') return;
    turn.current += 1;
    isOpening.current = false;
    const closeTurn = turn.current;
    setPhase('closing');
    onOpenChange?.(false);
    const { clock, opening, from, active, width, height, highlighted } = motion;
    scheduleOnUI(() => {
      from.set(Math.min(1, Math.max(width.get(), height.get())));
      opening.set(false);
      highlighted.set('');
      clock.set(0);
      clock.set(
        withTiming(CLOSE_DURATION, CLOSE_CLOCK, finished => {
          if (!finished) return;
          active.set(0);
          scheduleOnRN(finishClose, closeTurn);
        }),
      );
    });
  }, [finishClose, motion, onOpenChange, phase]);

  /** No morph: the screen is going away, and the menu must not float over the next one. */
  const closeNow = useCallback(() => {
    if (!session) return;
    turn.current += 1;
    isOpening.current = false;
    const { clock, opening, from, active } = motion;
    scheduleOnUI(() => {
      cancelAnimation(clock);
      opening.set(false);
      from.set(0);
      active.set(0);
    });
    if (phase === 'open') onOpenChange?.(false);
    unmount();
  }, [motion, onOpenChange, phase, session, unmount]);

  const select = useCallback(
    (id: string) => {
      const action = itemActions.current.get(id);
      close();
      action?.();
    },
    [close],
  );

  const registerItem = useCallback((id: string, onSelect: (() => void) | null) => {
    if (onSelect) itemActions.current.set(id, onSelect);
    else itemActions.current.delete(id);
  }, []);

  useEffect(() => {
    if (phase !== 'open') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return (): void => subscription.remove();
  }, [close, phase]);

  useCloseOnScreenBlur(closeNow);

  const state = useMemo<DropdownMenuState>(
    () => ({ phase, session, placement, motion, open, close, begin, select, registerItem }),
    [phase, session, placement, motion, open, close, begin, select, registerItem],
  );

  return <DropdownMenuProvider value={state}>{children}</DropdownMenuProvider>;
}

type DropdownMenuTriggerProps = {
  /** The icon on the trigger's glass, sized and coloured by the caller. */
  children: ReactNode;
  accessibilityLabel: string;
  /**
   * False when the trigger sits on glass of its own (a header's group of
   * buttons): only its icon is drawn, 46 tall, and it stays in view while the
   * menu fades in growing out of it and fades out pouring back.
   */
  glass?: boolean;
  /** The bare trigger's width; the glass one is a 46 circle. */
  width?: number;
};

/** The id of the row whose span holds `y`, measured from the menu's top; '' for none. */
function itemAtY(spans: Record<string, ItemSpan>, y: number): string {
  'worklet';
  for (const id of Object.keys(spans)) {
    const span = spans[id];
    if (span && y >= span.top && y < span.bottom) return id;
  }
  return '';
}

/**
 * The round glass button that opens the menu, and that the menu grows out of.
 * While the menu is up, the morph draws the trigger itself, so the real one is
 * hidden under it.
 */
function DropdownMenuTrigger({
  children,
  accessibilityLabel,
  glass = true,
  width = GLASS_BUTTON_SIZE,
}: DropdownMenuTriggerProps): ReactElement {
  const { phase, motion, open, close, select } = useDropdownMenu('DropdownMenu.Trigger');
  const { active, clock, opening, from, highlighted, itemSpans, endRect } = motion;
  const pressed = useSharedValue(0);

  const openAt = useCallback(
    (x: number, y: number, width: number, height: number, fromHold: boolean) => {
      if (fromHold) void haptics.longPress();
      // A bare trigger stays where it is, so the morph has no copy of it to draw.
      open({ x, y, width, height }, glass ? children : null);
    },
    [children, glass, open],
  );

  /** Hold, then drag onto a row and let go: the row under the finger is picked. */
  const holdGesture = useMemo(
    () =>
      Gesture.Pan()
        .activateAfterLongPress(MENU_LONG_PRESS_MS)
        .onStart(event => {
          // Where the trigger is: the finger's place on screen, less its place on the trigger.
          scheduleOnRN(
            openAt,
            event.absoluteX - event.x,
            event.absoluteY - event.y,
            width,
            GLASS_BUTTON_SIZE,
            true,
          );
        })
        .onUpdate(event => {
          const menu = endRect.get();
          const inside = event.absoluteX >= menu.x && event.absoluteX <= menu.x + menu.width;
          const id = inside ? itemAtY(itemSpans.get(), event.absoluteY - menu.y) : '';
          if (id !== highlighted.get()) highlighted.set(id);
        })
        .onEnd(() => {
          const id = highlighted.get();
          highlighted.set('');
          if (id !== '') scheduleOnRN(select, id);
        }),
    [endRect, highlighted, itemSpans, openAt, select, width],
  );

  // Hidden once the menu has taken over drawing it (see `glassHandedOver`).
  const triggerAnimatedStyle = useAnimatedStyle(() => ({
    opacity:
      glass && glassHandedOver(clock.get(), opening.get(), from.get()) ? 1 - active.get() : 1,
    transform: [{ scale: 1 - (1 - PRESSED_SCALE) * pressed.get() }],
  }));

  return (
    <GestureDetector gesture={holdGesture}>
      <Animated.View collapsable={false}>
        <Pressable
          onPress={event => {
            if (phase === 'open') {
              close();
              return;
            }
            // As for the hold: the touch on screen, less the touch on the trigger.
            const { pageX, pageY, locationX, locationY } = event.nativeEvent;
            openAt(pageX - locationX, pageY - locationY, width, GLASS_BUTTON_SIZE, false);
          }}
          onPressIn={() => {
            pressed.set(withSpring(1, PRESS_SPRING));
            void haptics.buttonTap();
          }}
          onPressOut={() => {
            pressed.set(withSpring(0, PRESS_SPRING));
          }}
          accessibilityRole='button'
          accessibilityLabel={accessibilityLabel}
          accessibilityState={{ expanded: phase === 'open' }}
          hitSlop={4}
        >
          {/* Untouchable inside, so a touch's position is always relative to the trigger itself. */}
          <View pointerEvents='none'>
            {glass ? (
              <GlassButtonSurface style={triggerAnimatedStyle}>{children}</GlassButtonSurface>
            ) : (
              <Animated.View style={[styles.bareTrigger, { width }, triggerAnimatedStyle]}>
                {children}
              </Animated.View>
            )}
          </View>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}

export { DropdownMenuRoot, DropdownMenuTrigger };

const styles = StyleSheet.create({
  bareTrigger: {
    height: GLASS_BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
