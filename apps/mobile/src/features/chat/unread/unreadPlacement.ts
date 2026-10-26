export type ChatUnreadPlacement = 'pending' | 'divider' | 'none';

// A revisit lands on the divider in about 0.8-1.0 s on device. Past this, an
// unread open lands with the rows it has instead of keeping the shimmer up.
export const UNREAD_OPEN_MAX_HOLD_MS = 3_000;

// The divider lands just below the floating date pill (8 pt margin + 25 pt pill),
// so the pill never covers it and message heights cannot move it.
export const UNREAD_DIVIDER_TOP_OFFSET = 40;

export const resolveUnreadPlacement = ({
  shouldAnchorToUnreadBoundary,
  isInitialLoadComplete,
  isLiveFresh,
  hasDivider,
  hasBoundaryCoverage,
  isCacheCurrent,
  hasInitialLoadError,
  hasHoldExpired,
}: {
  shouldAnchorToUnreadBoundary: boolean;
  isInitialLoadComplete: boolean;
  isLiveFresh: boolean;
  hasDivider: boolean;
  hasBoundaryCoverage: boolean;
  isCacheCurrent: boolean;
  hasInitialLoadError: boolean;
  hasHoldExpired: boolean;
}): ChatUnreadPlacement => {
  if (!shouldAnchorToUnreadBoundary) return 'pending';
  const isLiveWindow = isInitialLoadComplete && isLiveFresh;
  // Rows on both sides of the boundary fix the divider's position, so a revisit
  // with a warm cache lands without waiting for the network.
  if (hasDivider) {
    return isLiveWindow || hasBoundaryCoverage || hasInitialLoadError || hasHoldExpired
      ? 'divider'
      : 'pending';
  }
  // No divider is final once the rows reach the channel's last activity:
  // nothing new is missing from them, so there is nothing to wait for.
  return isLiveWindow || isCacheCurrent || hasInitialLoadError || hasHoldExpired
    ? 'none'
    : 'pending';
};
