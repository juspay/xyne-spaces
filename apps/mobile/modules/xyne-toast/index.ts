import { requireNativeModule } from 'expo';

/** Why a toast left the screen. */
export type NativeToastDismissReason =
  /** Its duration ran out. */
  | 'timeout'
  /** The user swiped or flung it aside. */
  | 'swipe'
  /** The user pressed its action, which dismisses. */
  | 'action'
  /** The user pressed its close button. */
  | 'close'
  /** The user pressed the toast itself, which dismisses. */
  | 'press'
  /** `hide` or `hideAll` was called, or the screen it was shown over went away. */
  | 'programmatic'
  /** Another toast was shown in its place. */
  | 'replaced'
  /** It never showed: there was no screen to show it over, or its window would not open. */
  | 'failed';

export type NativeToastEvent =
  | { id: string; type: 'show' }
  | { id: string; type: 'action' }
  | { id: string; type: 'press' }
  | { id: string; type: 'dismiss'; reason: NativeToastDismissReason };

export type NativeToastIcon =
  | {
      kind: 'vector';
      /** SVG path data, each drawn in turn. */
      paths: readonly string[];
      /** Side of the square the paths are drawn in. */
      viewBox: number;
      style: 'stroke' | 'fill';
      /** In `viewBox` units. */
      strokeWidth: number;
    }
  | { kind: 'spinner' }
  | { kind: 'image'; uri: string; tint: boolean; shape: 'circle' | 'rounded' };

/** Colours as `processColor` produces them. */
export type NativeToastColors = {
  background?: number | undefined;
  title?: number | undefined;
  description?: number | undefined;
  action?: number | undefined;
  icon?: number | undefined;
};

/** Everything the native side needs to draw one toast; nothing is left for it to default. */
export type NativeToastPayload = {
  id: string;
  title?: string | undefined;
  description?: string | undefined;
  /** Flat `[start, end, start, end…]` UTF-16 offsets into `description` set in bold. */
  descriptionBold: number[];
  icon?: NativeToastIcon | undefined;
  iconAnimated: boolean;
  actionLabel?: string | undefined;
  actionDismisses: boolean;
  closeButton: boolean;
  /** Milliseconds on screen once settled; negative stays until dismissed. */
  duration: number;
  swipeToDismiss: boolean;
  pressable: boolean;
  dismissOnPress: boolean;
  position: 'top' | 'bottom';
  /** Distance from the safe area's edge; absent takes the app-wide inset. */
  offset?: number | undefined;
  avoidKeyboard: boolean;
  colors: NativeToastColors;
  titleLines: number;
  descriptionLines: number;
  announcement: string;
};

type XyneToastNativeModule = {
  show(payload: NativeToastPayload): void;
  update(payload: NativeToastPayload): void;
  hide(id: string): void;
  hideAll(): void;
  setInsets(top: number, bottom: number): void;
  addListener(
    eventName: 'onToastEvent',
    listener: (event: NativeToastEvent) => void,
  ): { remove(): void };
};

/**
 * The toast, drawn and animated natively: an overlay above the app's own
 * views, sheets and dialogs, that never takes focus from them.
 *
 * Every call returns at once and takes effect on the main thread. Use the
 * `toast` API in `src/ui/toast` rather than this module directly.
 */
export const XyneToast = requireNativeModule<XyneToastNativeModule>('XyneToast');
