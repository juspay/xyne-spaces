import { useId, type ReactElement, type ReactNode } from 'react';
import {
  PixelRatio,
  Platform,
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
  GLASS_FADE_IN,
  ICON_FADE_CLOSE,
  ICON_FADE_OPEN,
  ICON_SHRINK,
  MENU_DIM_OPACITY,
  MENU_MIN_WIDTH,
  MENU_PADDING_Y,
  MENU_RADIUS,
  MENU_SCREEN_MARGIN,
  WOBBLE_WIDTH_SHARE,
} from './constants';
import { DropdownMenuProvider, useDropdownMenu, type MenuSession } from './context';
import { glassHandedOver, smoothstep } from './motion';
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

/**
 * The shape on whole pixels: at the start and the end it is exactly the
 * trigger's or the menu's, and never shifts by a fraction as one hands over to
 * the other.
 */
function onPixels(rect: Rect, scale: number): Rect {
  'worklet';
  const left = Math.round(rect.x * scale) / scale;
  const top = Math.round(rect.y * scale) / scale;
  const right = Math.round((rect.x + rect.width) * scale) / scale;
  const bottom = Math.round((rect.y + rect.height) * scale) / scale;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * How far the morph is, 0–1, by its faster side: what the fades, the dim and
 * the glass's tint follow, so they keep up with the shape as it leads.
 */
function progressOf(width: number, height: number): number {
  'worklet';
  return Math.min(Math.max(Math.max(width, height), 0), 1);
}

const PIXEL_SCALE = PixelRatio.get();
/**
 * iOS draws no blur or glass under an opacity below 1 on the effect or any view
 * holding it (UIVisualEffectView), so there the glass is shown or hidden, never
 * faded. Android's glass is a shader, which fades fine.
 */
const GLASS_FADES = Platform.OS !== 'ios';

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
  const { clock, from, width, height, wobble, opening, active, startRect, endRect } = motion;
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

  const progress = useDerivedValue(() => progressOf(width.get(), height.get()));

  const dimAnimatedStyle = useAnimatedStyle(() => ({
    opacity: MENU_DIM_OPACITY * progress.get(),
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

  // A glass trigger becomes the menu's glass. A bare one (no glass of its
  // own) stays in view, so the menu's glass fades in as it grows out of it and
  // out as it pours back, never ending as a second glass over the trigger.
  const fadesWithMorph = session.icon == null;
  const shapeAnimatedStyle = useAnimatedStyle(() => {
    const shape = onPixels(
      shapeAt(startRect.get(), endRect.get(), width.get(), height.get()),
      PIXEL_SCALE,
    );
    const squash = wobble.get();
    const shown = fadesWithMorph ? Math.min(progress.get() / GLASS_FADE_IN, 1) : 1;
    const handedOver = glassHandedOver(clock.get(), opening.get(), from.get());
    const visibility = handedOver ? active.get() * shown : 0;
    return {
      left: shape.x,
      top: shape.y,
      width: shape.width,
      height: shape.height,
      borderRadius: shapeRadius.get(),
      opacity: GLASS_FADES ? visibility : 1,
      transform:
        GLASS_FADES || visibility > 0
          ? [{ scaleX: 1 + squash * WOBBLE_WIDTH_SHARE }, { scaleY: 1 - squash }]
          : [{ scale: 0 }],
    };
  });

  /** The trigger's icon, drawn where it is: it fades and shrinks away as the menu takes over. */
  const triggerAnimatedStyle = useAnimatedStyle(() => {
    const start = startRect.get();
    const shape = onPixels(shapeAt(start, endRect.get(), width.get(), height.get()), PIXEL_SCALE);
    const fadeSpan = opening.get() ? ICON_FADE_OPEN : ICON_FADE_CLOSE;
    const gone = Math.min(progress.get() / fadeSpan, 1);
    const shrunk = Math.min(progress.get() / ICON_FADE_OPEN, 1);
    return {
      // Where it already sits, sent each frame: see `menuAnimatedStyle`.
      left: 0,
      top: 0,
      opacity: 1 - gone,
      transform: [
        { translateX: start.x - shape.x },
        { translateY: start.y - shape.y },
        { scale: 1 - ICON_SHRINK * shrunk },
      ],
    };
  });

  /** The rows fade in as the menu opens, riding its width as it grows. */
  const menuAnimatedStyle = useAnimatedStyle(() => {
    const end = endRect.get();
    const shape = shapeAt(startRect.get(), end, width.get(), height.get());
    const [fadeFrom, fadeTo] = opening.get() ? CONTENT_FADE_OPEN : CONTENT_FADE_CLOSE;
    return {
      // The corner it already hangs from, sent each frame. An update holding
      // only a transform and an opacity reaches the screen a frame before the
      // shape, which is laid out; with a layout prop in it, it goes through
      // layout too and lands with the shape, so the rows never run ahead of
      // the glass they sit in.
      ...anchor,
      opacity: smoothstep(fadeFrom, fadeTo, progress.get()),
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
          <ChromeBlur
            variant='menu'
            color={colors.surface}
            cornerRadius={shapeRadius}
            blendFrom={{ variant: 'bar', progress }}
          />
        )}
        {/* One glass from button to menu: its rim follows the shape the whole way. */}
        <GlassRim radius={shapeRadius} />
        {session.icon ? (
          <Animated.View
            pointerEvents='none'
            style={[
              styles.trigger,
              { width: trigger.width, height: trigger.height },
              triggerAnimatedStyle,
            ]}
          >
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
