import { useCallback, useEffect, useRef } from 'react';

import {
  GLASS_HANDOFF,
  CLOSE_HEIGHT,
  CLOSE_WIDTH,
  CLOSE_WOBBLE,
  OPEN_HEIGHT_DELAY,
  OPEN_HEIGHT_SPRING,
  OPEN_SETTLE,
  OPEN_WIDTH_SPRING,
} from './constants';

/*
 * The morph as plain functions of one clock, so the whole of it runs on the
 * UI thread from a single timing value. Each takes `from`, the size the menu
 * was at when the clock started, so an open or close that interrupts the other
 * carries on from where it was.
 */

/** A damped spring's step response at `t` seconds: 0 at rest, settling on 1. */
function springStep(t: number, damping: number, period: number): number {
  'worklet';
  if (t <= 0) return 0;
  const natural = (2 * Math.PI) / period;
  const root = Math.sqrt(1 - damping * damping);
  const damped = natural * root;
  return (
    1 -
    Math.exp(-damping * natural * t) *
      (Math.cos(damped * t) + (damping / root) * Math.sin(damped * t))
  );
}

/** 0 below `edge0`, 1 above `edge1`, and an S-curve between. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  'worklet';
  const u = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return u * u * (3 - 2 * u);
}

/** How far the menu's width has gone from the trigger's (0) to its own (1). */
export function menuWidthAt(t: number, opening: boolean, from: number): number {
  'worklet';
  if (opening) {
    if (t >= OPEN_SETTLE) return 1;
    return from + (1 - from) * springStep(t, OPEN_WIDTH_SPRING.damping, OPEN_WIDTH_SPRING.period);
  }
  return from * (1 - smoothstep(0, CLOSE_WIDTH, t));
}

/** As `menuWidthAt`, for the height, which follows the width a moment later. */
export function menuHeightAt(t: number, opening: boolean, from: number): number {
  'worklet';
  if (opening) {
    if (t >= OPEN_SETTLE) return 1;
    return (
      from +
      (1 - from) *
        springStep(t - OPEN_HEIGHT_DELAY, OPEN_HEIGHT_SPRING.damping, OPEN_HEIGHT_SPRING.period)
    );
  }
  return from * (1 - smoothstep(0, CLOSE_HEIGHT, t));
}

/** The trigger's squash once the menu has poured back into it: a decaying wobble, 0 at rest. */
export function settleWobbleAt(t: number, opening: boolean, from: number): number {
  'worklet';
  if (opening) return 0;
  const since = t - CLOSE_HEIGHT;
  if (since <= 0 || since >= CLOSE_WOBBLE.settle) return 0;
  return (
    CLOSE_WOBBLE.amplitude *
    from *
    Math.exp(-since / CLOSE_WOBBLE.decay) *
    Math.sin((2 * Math.PI * since) / CLOSE_WOBBLE.period)
  );
}

/**
 * Whether the menu has taken over from the real trigger: at once when it
 * closes or reopens mid-way, and on an open from rest once its glass has had
 * time to draw.
 */
export function glassHandedOver(t: number, opening: boolean, from: number): boolean {
  'worklet';
  return !opening || from > 0 || t >= GLASS_HANDOFF;
}

/** How long the clock runs for an open, and for a close including the settle. */
export const OPEN_DURATION = OPEN_SETTLE;
export const CLOSE_DURATION = CLOSE_HEIGHT + CLOSE_WOBBLE.settle;

/**
 * Runs a menu choice once the menu has poured back into its trigger, so a tray
 * or sheet the choice opens does not rise over the closing menu.
 */
export function useRunAfterClose(): (action: () => void) => void {
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => (): void => clearTimeout(pending.current), []);
  return useCallback((action: () => void): void => {
    clearTimeout(pending.current);
    pending.current = setTimeout(action, CLOSE_DURATION * 1000);
  }, []);
}
