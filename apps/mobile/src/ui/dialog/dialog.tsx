import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  BackHandler,
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useCSSVariable, useUniwind } from 'uniwind';

import { Portal } from '@/src/components/primitives/portal';
import { EffectSurface } from '@/src/ui/chrome-blur';
import { Z_INDEX } from '@/src/ui/z-index';

import {
  DIALOG_DIM,
  DIALOG_HIDE,
  DIALOG_MAX_WIDTH,
  DIALOG_PADDING_BOTTOM,
  DIALOG_PADDING_TOP,
  DIALOG_PADDING_X,
  DIALOG_RADIUS,
  DIALOG_SHOW,
  DIALOG_SIDE_MARGIN,
  DIALOG_START_SCALE,
  DIALOG_TINT_ALPHA,
} from './constants';
import { DialogProvider } from './context';

export type DialogProps = {
  open: boolean;
  /** Asked to change: `false` from the dim, Back or a `Dialog.Close`. */
  onOpenChange: (open: boolean) => void;
  /**
   * Whether the dim and Back close it. Turn it off while the dialog is busy,
   * so a stray tap can't drop a save half way. `Dialog.Close` still closes.
   */
  dismissible?: boolean;
  /** Once it has faded out and left the screen. */
  onClosed?: () => void;
  /** What a screen reader announces the dialog as; usually its title. */
  accessibilityLabel?: string;
  children: ReactNode;
};

/**
 * A card over the app that asks one thing: a confirmation, a name, a choice.
 *
 * Controlled by `open`. It mounts on opening and fades and grows in; on
 * closing it fades out, then unmounts — so keep the `<Dialog>` rendered and
 * flip `open`, rather than mounting it with the dialog. Whatever it holds is
 * fresh each time it opens.
 *
 * The card is solid with blur off, and frosts the screen behind it with blur
 * on (Settings → Power saving); in light it stays solid either way. It stays centred in whatever the
 * keyboard leaves free, following the keyboard as it comes and goes. It is
 * drawn in the app's root overlay host, above every screen and outside every
 * `BlurTarget`, wherever the `<Dialog>` itself is rendered.
 *
 * ```tsx
 * <Dialog open={isRenaming} onOpenChange={setIsRenaming} accessibilityLabel='Rename'>
 *   <Dialog.Title>Rename</Dialog.Title>
 *   <Dialog.Description>Everyone in the channel sees the new name.</Dialog.Description>
 *   <Dialog.Field value={name} onChangeText={setName} focusOnOpen />
 *   <Dialog.Actions>
 *     <Dialog.Close>Cancel</Dialog.Close>
 *     <Dialog.Action onPress={save}>Save</Dialog.Action>
 *   </Dialog.Actions>
 * </Dialog>
 * ```
 */
export function DialogRoot({
  open,
  onOpenChange,
  dismissible = true,
  onClosed,
  accessibilityLabel,
  children,
}: DialogProps): ReactElement | null {
  const [isMounted, setIsMounted] = useState(open);

  // Mounting on the render that opens it, rather than an effect later, saves a
  // frame of nothing between the tap and the dialog starting to show.
  if (open && !isMounted) {
    setIsMounted(true);
  }

  const handleHidden = useCallback(() => {
    setIsMounted(false);
    onClosed?.();
  }, [onClosed]);

  if (!isMounted) {
    return null;
  }

  return (
    <DialogLayer
      open={open}
      onOpenChange={onOpenChange}
      dismissible={dismissible}
      onHidden={handleHidden}
      accessibilityLabel={accessibilityLabel}
    >
      {children}
    </DialogLayer>
  );
}

type DialogLayerProps = Omit<DialogProps, 'onClosed' | 'dismissible' | 'accessibilityLabel'> & {
  dismissible: boolean;
  accessibilityLabel: string | undefined;
  onHidden: () => void;
};

/** The dim and the card, from the moment the dialog opens until it has faded out. */
function DialogLayer({
  open,
  onOpenChange,
  dismissible,
  onHidden,
  accessibilityLabel,
  children,
}: DialogLayerProps): ReactElement {
  const portalName = `dialog-${useId()}`;
  const { width } = useWindowDimensions();
  const { theme } = useUniwind();
  const scheme = theme === 'dark' ? 'dark' : 'light';
  // The card is the page colour in light, and a step up from it in dark,
  // where a card the page's own black would not lift off the dim.
  const pageColor = useCSSVariable('--color-spaces-background') as string;
  const raisedColor = useCSSVariable('--color-spaces-surface') as string;
  const surfaceColor = scheme === 'dark' ? raisedColor : pageColor;

  const shown = useSharedValue(0);
  const keyboard = useReanimatedKeyboardAnimation();

  // Reopened while still fading out, the fade-in takes over from wherever it
  // got to, and the cancelled fade-out reports unfinished, so nothing unmounts.
  useEffect(() => {
    if (open) {
      shown.set(withTiming(1, DIALOG_SHOW));
      return;
    }
    Keyboard.dismiss();
    shown.set(
      withTiming(0, DIALOG_HIDE, finished => {
        if (finished) scheduleOnRN(onHidden);
      }),
    );
  }, [onHidden, open, shown]);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const dismiss = useCallback(() => {
    if (dismissible) close();
  }, [close, dismissible]);

  // Back belongs to the dialog while it is open: it closes it, or, while the
  // dialog isn't dismissible, does nothing rather than reach the screen below.
  useEffect(() => {
    if (!open) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      dismiss();
      return true;
    });
    return (): void => subscription.remove();
  }, [dismiss, open]);

  const dialog = useMemo(() => ({ close }), [close]);

  const dimAnimatedStyle = useAnimatedStyle(() => ({ opacity: shown.get() }));

  // The keyboard's height is negative when up, and half of it lifts the card
  // to the middle of what is left.
  const centreAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: keyboard.height.get() / 2 }],
  }));

  const cardAnimatedStyle = useAnimatedStyle(() => ({
    opacity: shown.get(),
    transform: [{ scale: DIALOG_START_SCALE + (1 - DIALOG_START_SCALE) * shown.get() }],
  }));

  const cardWidth = Math.min(width - DIALOG_SIDE_MARGIN * 2, DIALOG_MAX_WIDTH);

  /*
   * The context is re-provided on the far side of the portal: its children
   * resolve context from the host's place in the tree, not from here.
   */
  return (
    <Portal name={portalName}>
      <DialogProvider value={dialog}>
        {/* Lets touches through as soon as it starts closing, not when it has gone. */}
        <View style={styles.layer} pointerEvents={open ? 'auto' : 'none'}>
          <Animated.View
            style={[styles.fill, { backgroundColor: DIALOG_DIM[scheme] }, dimAnimatedStyle]}
          >
            <Pressable
              style={styles.fill}
              onPress={dismiss}
              accessibilityRole='button'
              accessibilityLabel='Close dialog'
              importantForAccessibility='no'
              accessibilityElementsHidden
            />
          </Animated.View>

          <Animated.View pointerEvents='box-none' style={[styles.centre, centreAnimatedStyle]}>
            <Animated.View
              accessibilityViewIsModal
              accessibilityLabel={accessibilityLabel}
              style={[styles.card, { width: cardWidth }, cardAnimatedStyle]}
            >
              <EffectSurface
                style={StyleSheet.absoluteFill}
                baseColor={surfaceColor}
                tintColor={surfaceColor}
                tintAlpha={DIALOG_TINT_ALPHA[scheme]}
                colorScheme={scheme}
                cornerRadius={DIALOG_RADIUS}
              />
              {children}
            </Animated.View>
          </Animated.View>
        </View>
      </DialogProvider>
    </Portal>
  );
}

const styles = StyleSheet.create({
  layer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: Z_INDEX.overlay,
    elevation: Z_INDEX.overlay,
  },
  fill: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  centre: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    borderRadius: DIALOG_RADIUS,
    overflow: 'hidden',
    paddingHorizontal: DIALOG_PADDING_X,
    paddingTop: DIALOG_PADDING_TOP,
    paddingBottom: DIALOG_PADDING_BOTTOM,
  },
});
