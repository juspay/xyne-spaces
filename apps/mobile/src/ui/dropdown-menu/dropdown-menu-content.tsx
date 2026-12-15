import { useId, type ReactElement, type ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useDerivedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCSSVariable } from 'uniwind';

import { Portal } from '@/src/components/primitives/portal';
import { cssVar } from '@/src/design-system';
import { ChromeBlur } from '@/src/ui/chrome-blur';
import { GlassRim } from '@/src/ui/glass-rim';
import { useGlassColors } from '@/src/ui/glass-button';
import { withAlpha } from '@/src/utils/color';

import {
  CONTENT_FADE_CLOSE,
  CONTENT_FADE_OPEN,
  CONTENT_MIN_SCALE,
  ICON_FADE_CLOSE,
  ICON_FADE_OPEN,
  ICON_SHRINK,
  MENU_DIM_OPACITY,
  MENU_MIN_WIDTH,
  MENU_PADDING_Y,
  MENU_RADIUS,
  MENU_SCREEN_MARGIN,
} from './constants';
import { DropdownMenuProvider, useDropdownMenu, type MenuSession } from './context';
import { smoothstep } from './motion';
import { placeMenu, type MenuAlign, type MenuPlacement, type Rect } from './placement';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** The morph's shape this frame: each side on its way from the trigger's to the menu's. */
function shapeAt(start: Rect, end: Rect, width: number, height: number): Rect {
  'worklet';
  const left = start.x + (end.x - start.x) * width;
  const right = start.x + start.width + (end.x + end.width - start.x - start.width) * width;
  const top = start.y + (end.y - start.y) * height;
  const bottom = start.y + start.height + (end.y + end.height - start.y - start.height) * height;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** How far the morph is, 0–1, by its smaller side: what the fades and the dim follow. */
function progressOf(width: number, height: number): number {
  'worklet';
  return Math.min(Math.max(Math.min(width, height), 0), 1);
}

type DropdownMenuContentProps = {
  children: ReactNode;
  /** Which of the trigger's sides the menu lines up with. */
  align?: MenuAlign;
  /**
   * The menu's glass in the colour of what it opens from: tinted with `color`,
   * then `color` laid again over it at `alpha`, as that glass is.
   */
  tint?: { color: string; alpha: number };
};

/**
 * The menu itself: its rows, as `DropdownMenu.Item` and `DropdownMenu.Separator`.
 * Rendered above everything while the menu is up, and not at all otherwise.
 *
 * Put the rows straight inside it (fragments are fine): a row finds itself
 * under a dragging finger by where it sits in the menu.
 */
function DropdownMenuContent({
  children,
  align = 'end',
  tint,
}: DropdownMenuContentProps): ReactElement | null {
  const state = useDropdownMenu('DropdownMenu.Content');
  const portalId = useId();
  if (!state.session) return null;

  // A portal renders its children elsewhere in the tree, outside this menu's
  // provider, so the rows get it again here.
  return (
    <Portal name={`dropdown-menu-${portalId}`}>
      <DropdownMenuProvider value={state}>
        <MenuOverlay session={state.session} align={align} tint={tint}>
          {children}
        </MenuOverlay>
      </DropdownMenuProvider>
    </Portal>
  );
}

type MenuOverlayProps = {
  session: MenuSession;
  align: MenuAlign;
  tint: DropdownMenuContentProps['tint'];
  children: ReactNode;
};

function MenuOverlay({ session, align, tint, children }: MenuOverlayProps): ReactElement {
  const { phase, placement, motion, begin, close } = useDropdownMenu('DropdownMenu.Content');
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const colors = useGlassColors();
  const scrim = useCSSVariable(cssVar('backdrop')) as string;

  const { trigger } = session;
  // Each style takes only what it reads: a style re-runs whenever any shared
  // value it captures changes.
  const { width, height, wobble, opening, active, startRect, endRect } = motion;
  // Until the menu has measured itself it is invisible; it hangs from the
  // aligned top corner meanwhile, which is where it most often opens.
  const horizontal = placement?.horizontal ?? (align === 'end' ? 'right' : 'left');
  const vertical = placement?.vertical ?? 'top';
  const anchor = anchorStyle(horizontal, vertical);

  const onMenuLayout = (event: LayoutChangeEvent): void => {
    if (placement) return;
    const measured = event.nativeEvent.layout;
    begin(
      placeMenu({
        trigger,
        width: measured.width,
        height: measured.height,
        screenWidth,
        screenHeight,
        insetTop: insets.top,
        insetBottom: insets.bottom,
        align,
      }),
    );
  };

  // ---- The morph, on the UI thread ----

  const dimAnimatedStyle = useAnimatedStyle(() => ({
    opacity: MENU_DIM_OPACITY * progressOf(width.get(), height.get()),
  }));

  /**
   * The shape's corner: the trigger's round end, easing to the menu's corner
   * as it settles. Shared by the clip and the surface, so glass bends light
   * along the same rim the clip cuts.
   */
  const shapeRadius = useDerivedValue(() => {
    const start = startRect.get();
    const shape = shapeAt(start, endRect.get(), width.get(), height.get());
    const settled = Math.min(Math.max(height.get(), 0), 1);
    const startRadius = start.height / 2;
    return Math.min(
      Math.min(shape.width, shape.height) / 2,
      startRadius + (MENU_RADIUS - startRadius) * settled,
    );
  });

  // With no trigger drawn in it (a bare one stays in view), the menu fades in
  // as it grows out of the trigger and out as it pours back, so it never ends
  // as a second glass over the trigger.
  const fadesWithMorph = session.icon == null;
  const shapeAnimatedStyle = useAnimatedStyle(() => {
    const shape = shapeAt(startRect.get(), endRect.get(), width.get(), height.get());
    const squash = wobble.get();
    const fadeSpan = opening.get() ? ICON_FADE_OPEN : ICON_FADE_CLOSE;
    const shown = fadesWithMorph
      ? smoothstep(0, fadeSpan, progressOf(width.get(), height.get()))
      : 1;
    return {
      left: shape.x,
      top: shape.y,
      width: shape.width,
      height: shape.height,
      borderRadius: shapeRadius.get(),
      opacity: active.get() * shown,
      transform: [{ scaleX: 1 + squash }, { scaleY: 1 - squash }],
    };
  });

  /** The trigger, drawn where it is: its glass and icon fade out as the menu takes over. */
  const triggerAnimatedStyle = useAnimatedStyle(() => {
    const start = startRect.get();
    const shape = shapeAt(start, endRect.get(), width.get(), height.get());
    const fadeSpan = opening.get() ? ICON_FADE_OPEN : ICON_FADE_CLOSE;
    const gone = Math.min(progressOf(width.get(), height.get()) / fadeSpan, 1);
    return {
      opacity: 1 - gone,
      transform: [
        { translateX: start.x - shape.x },
        { translateY: start.y - shape.y },
        { scale: 1 - ICON_SHRINK * gone },
      ],
    };
  });

  /** The rows fade in as the menu opens, riding its width as it grows. */
  const menuAnimatedStyle = useAnimatedStyle(() => {
    const end = endRect.get();
    const shape = shapeAt(startRect.get(), end, width.get(), height.get());
    const progress = progressOf(width.get(), height.get());
    const [fadeFrom, fadeTo] = opening.get() ? CONTENT_FADE_OPEN : CONTENT_FADE_CLOSE;
    return {
      opacity: smoothstep(fadeFrom, fadeTo, progress),
      transform: [
        { scale: end.width > 0 ? Math.max(CONTENT_MIN_SCALE, shape.width / end.width) : 1 },
      ],
    };
  });

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents='box-none'>
      <AnimatedPressable
        onPress={close}
        pointerEvents={phase === 'open' ? 'auto' : 'none'}
        accessibilityRole='button'
        accessibilityLabel='Close menu'
        style={[StyleSheet.absoluteFill, { backgroundColor: scrim }, dimAnimatedStyle]}
      />
      <Animated.View
        pointerEvents={phase === 'open' ? 'box-none' : 'none'}
        style={[styles.shape, { boxShadow: colors.shadow }, shapeAnimatedStyle]}
      >
        {tint ? (
          <>
            <ChromeBlur variant='bar' color={tint.color} cornerRadius={shapeRadius} />
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: withAlpha(tint.color, tint.alpha) },
              ]}
            />
          </>
        ) : (
          <ChromeBlur variant='menu' color={colors.surface} cornerRadius={shapeRadius} />
        )}
        {session.icon ? (
          <Animated.View
            pointerEvents='none'
            style={[
              styles.trigger,
              { width: trigger.width, height: trigger.height, borderRadius: trigger.height / 2 },
              triggerAnimatedStyle,
            ]}
          >
            <ChromeBlur variant='bar' color={colors.surface} cornerRadius={trigger.height / 2} />
            {/* The trigger's own rim: its stand-in here looks just like it, rim and all. */}
            <GlassRim radius={trigger.height / 2} />
            {session.icon}
          </Animated.View>
        ) : null}
        {/*
          A screen-sized frame hung from the menu's corner. The menu lays out
          inside it at its own size, however small the morph still is, so the
          rows never re-wrap as it grows; the morph's rounded clip reveals them.
        */}
        <View
          pointerEvents='box-none'
          style={[styles.frame, anchor, { width: screenWidth, height: screenHeight }]}
        >
          <Animated.View
            onLayout={onMenuLayout}
            accessibilityRole='menu'
            style={[
              styles.menu,
              anchor,
              {
                maxWidth: screenWidth - MENU_SCREEN_MARGIN * 2,
                transformOrigin: `${vertical} ${horizontal}`,
              },
              menuAnimatedStyle,
            ]}
          >
            {children}
          </Animated.View>
        </View>
      </Animated.View>
    </View>
  );
}

/** Pins a view to the corner the menu grows from. */
function anchorStyle(
  horizontal: MenuPlacement['horizontal'],
  vertical: MenuPlacement['vertical'],
): ViewStyle {
  const x: ViewStyle = horizontal === 'right' ? { right: 0 } : { left: 0 };
  const y: ViewStyle = vertical === 'top' ? { top: 0 } : { bottom: 0 };
  return { ...x, ...y };
}

const styles = StyleSheet.create({
  shape: {
    position: 'absolute',
    overflow: 'hidden',
  },
  trigger: {
    position: 'absolute',
    left: 0,
    top: 0,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  frame: {
    position: 'absolute',
  },
  menu: {
    position: 'absolute',
    minWidth: MENU_MIN_WIDTH,
    paddingVertical: MENU_PADDING_Y,
  },
});

export { DropdownMenuContent };
