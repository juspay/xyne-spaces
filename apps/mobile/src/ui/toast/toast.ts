import { processColor, type ColorValue } from 'react-native';

import {
  XyneToast,
  type NativeToastColors,
  type NativeToastDismissReason,
  type NativeToastEvent,
  type NativeToastPayload,
} from '@/modules/xyne-toast';
import { coral, neutral } from '@/src/design-system/tokens';
import { triggerHaptic, type HapticScenario } from '@/src/utils/haptics';

import { resolveToastIcon, type ToastIcon, type ToastIconName } from './icons';
import { parseToastMarkup } from './markup';

export type ToastDismissReason = NativeToastDismissReason;

/**
 * How long a toast stays once it has settled, before it leaves by itself.
 *
 * - `'short'` 1.5s, for a bare confirmation: "Copied".
 * - `'long'` 2.75s, the usual.
 * - `'prolonged'` 5s, for a toast with something to read or press.
 * - `'persistent'`: until it is dismissed — by the user, or by `hide`.
 * - A number of milliseconds.
 *
 * The clock only runs while the toast is settled and untouched: it starts
 * once the toast has arrived, stops while a finger is on it, and starts over
 * when the finger lifts.
 */
export type ToastDuration = 'short' | 'long' | 'prolonged' | 'persistent' | number;

export const TOAST_DURATIONS = {
  short: 1500,
  long: 2750,
  prolonged: 5000,
} as const;

/** A preset of icon and haptic for what the toast is saying. */
export type ToastTone = 'default' | 'success' | 'error' | 'warning' | 'info' | 'loading';

export type ToastColors = {
  background?: ColorValue;
  title?: ColorValue;
  description?: ColorValue;
  action?: ColorValue;
  icon?: ColorValue;
};

export type ToastAction = {
  label: string;
  onPress?: (toast: ToastHandle) => void;
  /** Whether pressing it also dismisses the toast. Default `true`. */
  dismiss?: boolean;
};

export type ToastOptions = {
  /**
   * Names the toast. Showing again under an id that is on screen updates
   * that toast in place rather than replacing it — as a progress toast does.
   * Default: a fresh id each time.
   */
  id?: string;
  /** The first line, in medium weight over the description when both are given. */
  title?: string;
  /** The supporting text. `**bold**` is set in bold unless `markup` is `false`. */
  description?: string;
  /** Read `**bold**` in the description. Default `true`. */
  markup?: boolean;

  /** Icon and haptic preset. Default `'default'`: neither. */
  tone?: ToastTone;
  /** Overrides the tone's icon; `null` shows none even where the tone has one. */
  icon?: ToastIcon | null;
  /** Spring the icon in as the toast arrives. Default `true`. */
  animateIcon?: boolean;

  /** A text button at the trailing edge. */
  action?: ToastAction;
  /** A close button at the trailing edge. Default `false`. */
  closeButton?: boolean;

  /**
   * Default: `'persistent'` for the loading tone, `'prolonged'` with an action
   * or a lot to read, `'long'` otherwise — and never under 5s while a screen
   * reader is on.
   */
  duration?: ToastDuration;
  /**
   * Whether the user can dismiss it at all. `false` turns off the swipe, the
   * close button and dismissing on press, so it leaves only by its duration
   * or by `hide`. Default `true`.
   */
  dismissible?: boolean;
  /** Swipe sideways to dismiss. Default: `dismissible`. */
  swipeToDismiss?: boolean;

  /** Makes the whole toast pressable: it dips when touched, and this runs on a tap. */
  onPress?: (toast: ToastHandle) => void;
  /** Dismiss when the toast itself is tapped. Default `false`; implies a pressable toast. */
  dismissOnPress?: boolean;

  /** Default `'bottom'`. */
  position?: 'top' | 'bottom';
  /**
   * Distance from the safe area's edge for this toast alone. Default: the
   * app-wide inset that `useToastInsets` sets, so it clears a tab bar.
   */
  offset?: number;
  /** Rise above the keyboard while it is up. Default `true`. */
  avoidKeyboard?: boolean;

  /** Overrides the theme's colours. */
  colors?: ToastColors;
  /** Default 2. */
  titleLines?: number;
  /** Default 3. */
  descriptionLines?: number;

  /** Default: the tone's haptic. `false` for none, or any haptic scenario. */
  haptic?: HapticScenario | boolean;
  /** What a screen reader says when it appears. Default: the title and description. */
  accessibilityAnnouncement?: string;

  onShow?: (toast: ToastHandle) => void;
  onDismiss?: (reason: ToastDismissReason, toast: ToastHandle) => void;
};

/**
 * Changes to a toast on screen. A key given as `undefined` goes back to its
 * default; a key left out keeps its value.
 */
export type ToastPatch = { [K in Exclude<keyof ToastOptions, 'id'>]?: ToastOptions[K] | undefined };

export type ToastHandle = {
  readonly id: string;
  /** Whether it is still on screen, or on its way. */
  readonly isVisible: boolean;
  /**
   * Changes it in place, keeping what is not given. The content crossfades,
   * the card resizes, and the duration counts from now. Nothing happens once
   * it has gone.
   */
  update: (patch: ToastPatch) => void;
  hide: () => void;
};

type Palette = Required<{ [K in keyof ToastColors]: ColorValue }>;

/**
 * The card's resting colours, the light theme's inverted: the foreground for
 * the card, the background for its text and icon, and the accent for the
 * action. `ToastHost` swaps in the current theme's.
 */
const DEFAULT_PALETTE: Palette = {
  background: neutral[900],
  title: neutral[0],
  description: neutral[0],
  action: coral[500],
  icon: neutral[0],
};

const TONE_ICON: Record<ToastTone, ToastIcon | null> = {
  default: null,
  success: 'success',
  error: 'error',
  warning: 'warning',
  info: 'info',
  loading: { spinner: true },
};

const TONE_HAPTIC: Record<ToastTone, HapticScenario | null> = {
  default: null,
  success: 'success',
  error: 'error',
  warning: 'warning',
  info: null,
  loading: null,
};

/** Past this much text, a toast is given the longer duration to be read in. */
const LONG_READ_CHARACTERS = 90;
/** The shortest a toast stays while a screen reader is on, so it can be read out. */
const SCREEN_READER_MIN_DURATION = 5000;

/**
 * A toast from the moment it is asked for until native says it has gone.
 *
 * `shown` waits for native's `show`: a toast native could not put up must
 * not read as visible. Native answers every show with `show` or with a
 * `failed` dismissal, so a record is always let go.
 */
type ToastRecord = {
  options: ToastOptions;
  handle: ToastHandle;
  shown: boolean;
};

const records = new Map<string, ToastRecord>();
let palette: Palette = DEFAULT_PALETTE;
let screenReaderEnabled = false;
let sequence = 0;
let subscribed = false;

function resolveDuration(options: ToastOptions): number {
  const tone = options.tone ?? 'default';
  const requested = options.duration;

  let duration: number;
  if (requested === 'persistent') {
    duration = -1;
  } else if (typeof requested === 'number') {
    duration = requested < 0 ? -1 : requested;
  } else if (requested !== undefined) {
    duration = TOAST_DURATIONS[requested];
  } else if (tone === 'loading') {
    duration = -1;
  } else {
    const length = (options.title?.length ?? 0) + (options.description?.length ?? 0);
    duration =
      options.action || length > LONG_READ_CHARACTERS
        ? TOAST_DURATIONS.prolonged
        : TOAST_DURATIONS.long;
  }

  if (duration >= 0 && screenReaderEnabled) {
    duration = Math.max(duration, SCREEN_READER_MIN_DURATION);
  }
  return duration;
}

function nativeColor(value: ColorValue): number | undefined {
  const processed = processColor(value);
  return typeof processed === 'number' ? processed : undefined;
}

function resolveColors(overrides: ToastColors | undefined): NativeToastColors {
  const merged = { ...palette, ...overrides };
  return {
    background: nativeColor(merged.background),
    title: nativeColor(merged.title),
    description: nativeColor(merged.description),
    action: nativeColor(merged.action),
    icon: nativeColor(merged.icon),
  };
}

/** Options to the native payload, every default applied. */
export function buildToastPayload(id: string, options: ToastOptions): NativeToastPayload | null {
  const title = options.title?.trim() || undefined;
  const rawDescription = options.description?.trim() || undefined;
  if (!title && !rawDescription) return null;

  const parsed =
    rawDescription && options.markup !== false
      ? parseToastMarkup(rawDescription)
      : { text: rawDescription, bold: [] };
  const description = parsed.text || undefined;

  const tone = options.tone ?? 'default';
  const icon = options.icon === undefined ? TONE_ICON[tone] : options.icon;
  const dismissible = options.dismissible ?? true;
  const dismissOnPress = dismissible && (options.dismissOnPress ?? false);

  return {
    id,
    title,
    description,
    descriptionBold: parsed.bold,
    icon: icon ? resolveToastIcon(icon) : undefined,
    iconAnimated: options.animateIcon ?? true,
    actionLabel: options.action?.label.trim() || undefined,
    actionDismisses: options.action?.dismiss ?? true,
    closeButton: dismissible && (options.closeButton ?? false),
    duration: resolveDuration(options),
    swipeToDismiss: options.swipeToDismiss ?? dismissible,
    pressable: options.onPress !== undefined || dismissOnPress,
    dismissOnPress,
    position: options.position ?? 'bottom',
    offset: options.offset,
    avoidKeyboard: options.avoidKeyboard ?? true,
    colors: resolveColors(options.colors),
    titleLines: Math.max(1, options.titleLines ?? 2),
    descriptionLines: Math.max(1, options.descriptionLines ?? 3),
    announcement:
      options.accessibilityAnnouncement ?? [title, description].filter(Boolean).join('. '),
  };
}

function hapticFor(options: ToastOptions): HapticScenario | null {
  if (options.haptic === false) return null;
  if (typeof options.haptic === 'string') return options.haptic;
  return TONE_HAPTIC[options.tone ?? 'default'];
}

function warnIfStuck(id: string, options: ToastOptions, payload: NativeToastPayload): void {
  if (!__DEV__) return;
  const userCanDismiss =
    payload.swipeToDismiss ||
    payload.closeButton ||
    payload.dismissOnPress ||
    (options.action && payload.actionDismisses);
  if (payload.duration < 0 && !userCanDismiss && options.tone !== 'loading') {
    // eslint-disable-next-line no-console
    console.warn(
      `[toast] "${id}" is persistent and cannot be dismissed by the user; only hide() will remove it.`,
    );
  }
}

function handleEvent(event: NativeToastEvent): void {
  const record = records.get(event.id);
  if (!record) return;
  const { options, handle } = record;

  switch (event.type) {
    case 'show':
      record.shown = true;
      options.onShow?.(handle);
      break;
    case 'action':
      options.action?.onPress?.(handle);
      break;
    case 'press':
      options.onPress?.(handle);
      break;
    case 'dismiss':
      record.shown = false;
      records.delete(event.id);
      options.onDismiss?.(event.reason, handle);
      break;
  }
}

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;
  XyneToast.addListener('onToastEvent', handleEvent);
}

function createHandle(id: string): ToastHandle {
  return {
    id,
    get isVisible(): boolean {
      return records.get(id)?.shown ?? false;
    },
    update: patch => updateToast(id, patch),
    hide: () => hideToast(id),
  };
}

function showToast(options: ToastOptions): ToastHandle {
  sequence += 1;
  const id = options.id ?? `toast-${sequence}`;
  const existing = records.get(id);
  const handle = existing?.handle ?? createHandle(id);

  const payload = buildToastPayload(id, options);
  if (!payload) {
    // eslint-disable-next-line no-console
    if (__DEV__) console.warn('[toast] A toast needs a title or a description; nothing was shown.');
    return handle;
  }
  warnIfStuck(id, options, payload);

  ensureSubscribed();
  // Shown again in place keeps what native last said; new, it waits for `show`.
  records.set(id, { options, handle, shown: existing?.shown ?? false });
  XyneToast.show(payload);

  // An update in place keeps quiet unless what it says has changed in kind.
  const haptic = hapticFor(options);
  if (haptic && (!existing || existing.options.tone !== options.tone)) {
    void triggerHaptic(haptic);
  }
  return handle;
}

function updateToast(id: string, patch: ToastPatch): void {
  // Still arriving counts: native updates a toast that is on its way in.
  const record = records.get(id);
  if (!record) return;
  const options = { ...record.options, ...patch, id } as ToastOptions;
  const payload = buildToastPayload(id, options);
  if (!payload) return;

  const toneChanged = patch.tone !== undefined && patch.tone !== record.options.tone;
  record.options = options;
  XyneToast.update(payload);

  const haptic = toneChanged ? hapticFor(options) : null;
  if (haptic) void triggerHaptic(haptic);
}

function hideToast(id: string): void {
  if (!records.has(id)) return;
  XyneToast.hide(id);
}

type ToneShortcut = (
  titleOrOptions: string | ToastOptions,
  options?: Omit<ToastOptions, 'tone' | 'title'>,
) => ToastHandle;

function withTone(tone: ToastTone): ToneShortcut {
  return (titleOrOptions, options) =>
    showToast(
      typeof titleOrOptions === 'string'
        ? { ...options, title: titleOrOptions, tone }
        : { ...titleOrOptions, tone },
    );
}

type PromiseStage<T> =
  string | Omit<ToastOptions, 'id'> | ((value: T) => string | Omit<ToastOptions, 'id'>);

function stageOptions<T>(stage: PromiseStage<T>, value: T): Omit<ToastOptions, 'id'> {
  const resolved = typeof stage === 'function' ? stage(value) : stage;
  return typeof resolved === 'string' ? { title: resolved } : resolved;
}

/**
 * A toast that follows a piece of work: a spinner while it runs, then
 * success or failure in the same card. If the user has dismissed it in the
 * meantime, the outcome is not shown again. Resolves or rejects as `promise` does.
 */
function promiseToast<T>(
  promise: Promise<T>,
  stages: {
    loading: string | Omit<ToastOptions, 'id'>;
    success: PromiseStage<T>;
    error: PromiseStage<unknown>;
  },
  options?: Omit<ToastOptions, 'title' | 'description' | 'tone'>,
): Promise<T> {
  const loading = typeof stages.loading === 'string' ? { title: stages.loading } : stages.loading;
  const handle = showToast({ dismissible: false, ...options, ...loading, tone: 'loading' });

  // A toast still arriving takes the outcome too; one that has gone, as when
  // the user dismissed it, is left gone (`update` ignores it).
  const settle = (patch: Omit<ToastOptions, 'id'>): void => {
    // The loading stage's lack of a duration and of dismissal is not carried on.
    handle.update({
      duration: undefined,
      dismissible: options?.dismissible,
      swipeToDismiss: options?.swipeToDismiss,
      icon: undefined,
      description: undefined,
      ...patch,
    });
  };

  promise.then(
    value => settle({ tone: 'success', ...stageOptions(stages.success, value) }),
    (error: unknown) => settle({ tone: 'error', ...stageOptions(stages.error, error) }),
  );
  return promise;
}

/**
 * Native toasts: a card that springs up from the bottom edge (or down from
 * the top), above everything, sheets and dialogs included.
 *
 * One is on screen at a time; a new one replaces it. Mount `<ToastHost />`
 * once near the root so toasts follow the theme.
 *
 * @example
 * toast.show({
 *   icon: 'star',
 *   title: 'Premium required',
 *   description: 'Pin up to **10 chats** with Premium.',
 *   action: { label: 'Unlock', onPress: openPremium },
 * });
 *
 * const handle = toast.show({ title: 'Uploading…', tone: 'loading' });
 * handle.update({ title: 'Uploaded', tone: 'success' });
 */
export const toast = {
  show: showToast,
  success: withTone('success'),
  error: withTone('error'),
  warning: withTone('warning'),
  info: withTone('info'),
  loading: withTone('loading'),
  promise: promiseToast,
  update: updateToast,
  hide: hideToast,
  /** Every toast leaves, as if `hide` were called on each. */
  hideAll: () => {
    if (records.size > 0) XyneToast.hideAll();
  },
  isVisible: (id: string): boolean => records.get(id)?.shown ?? false,
} as const;

/** Set by `ToastHost`. */
export function setToastPalette(next: Partial<Palette>): void {
  palette = { ...DEFAULT_PALETTE, ...next };
}

/** Set by `ToastHost`. */
export function setToastScreenReaderEnabled(enabled: boolean): void {
  screenReaderEnabled = enabled;
}

export type { ToastIcon, ToastIconName };
