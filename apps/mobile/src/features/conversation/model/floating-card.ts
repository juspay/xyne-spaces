import {
  FLOATING_CARD_NAV_BAR_GAP,
  TRAY_DISMISS_DISTANCE,
  TRAY_DISMISS_VELOCITY,
} from '../constants/trays';

/**
 * How far a floating card (the "+" tray, the bubbles' Close) ends above the
 * screen bottom: its Figma gap, floating over the iOS home indicator, but
 * clear of an Android navigation bar, which takes taps.
 */
export function floatingCardBottom(
  gap: number,
  safeAreaBottom: number,
  navigationBarTakesTaps: boolean,
): number {
  if (!navigationBarTakesTaps) return gap;
  return Math.max(gap, safeAreaBottom + FLOATING_CARD_NAV_BAR_GAP);
}

/**
 * A drag that ends far enough down, or is flung down, closes a tray card; one
 * flung back up keeps it open however far it went.
 */
export function trayDragCloses(distance: number, velocity: number): boolean {
  'worklet';
  if (velocity <= -TRAY_DISMISS_VELOCITY) return false;
  return distance >= TRAY_DISMISS_DISTANCE || velocity >= TRAY_DISMISS_VELOCITY;
}
