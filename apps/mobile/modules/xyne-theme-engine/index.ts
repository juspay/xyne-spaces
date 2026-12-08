import { requireOptionalNativeModule } from 'expo';

/** A view's shadow node, as React Native hands it to native code. */
export type ShadowNodeHandle = object;

export type EngineCounters = { commits: number; cloned: number; ms: number };

/**
 * Keeps views' colour props on colours held in numbered slots, so changing a
 * slot recolours every view bound to it without a React render.
 *
 * Prop ids are indexes into `ENGINE_PROPS`. Colours are ARGB numbers, as
 * `processColor` gives on Android.
 */
export type ThemeEngine = {
  /** Binds props of a view to slots, replacing earlier bindings of the same props. `stale`: it may not show them yet. */
  bind(node: ShadowNodeHandle, propSlotPairs: number[], stale: boolean): void;
  /** Unbinds the given props of a view. */
  unbind(node: ShadowNodeHandle, props: number[]): void;
  /**
   * Writes `[slot, colour, slot, colour, …]`: a colour, `null` for none, or
   * `undefined` to forget the slot. `changed`: bound views may show the old
   * colour, so the next `apply` checks them.
   */
  setSlots(slotColourPairs: (number | null | undefined)[], changed: boolean): void;
  /** Commits changed slots and stale views, in one commit per surface. */
  apply(): EngineCounters;
  stats(): EngineCounters & { bound: number };
};

/** The props the engine can set, in its id order. */
export const ENGINE_PROPS = [
  'color',
  'backgroundColor',
  'borderColor',
  'borderLeftColor',
  'borderRightColor',
  'borderTopColor',
  'borderBottomColor',
  'borderStartColor',
  'borderEndColor',
  'borderBlockColor',
  'borderBlockStartColor',
  'borderBlockEndColor',
  'shadowColor',
  'outlineColor',
  'textDecorationColor',
  'textShadowColor',
  /** An Android ripple's colour (`android_ripple.color` on a pressable). */
  'rippleColor',
] as const;

declare global {
  var __xyneThemeEngine: ThemeEngine | undefined;
}

const native = requireOptionalNativeModule<{ install(): boolean }>('XyneThemeEngine');

/** The C++ engine, installed on first use; null where there is none (iOS, web). */
export function getThemeEngine(): ThemeEngine | null {
  if (globalThis.__xyneThemeEngine === undefined && native !== null) {
    native.install();
  }
  return globalThis.__xyneThemeEngine ?? null;
}
