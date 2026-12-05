import type { ReactElement } from 'react';
import { usePassiveBundleUpdate } from '../../hooks/usePassiveBundleUpdate';

/**
 * Side-effect-only component (renders nothing) that moves the app onto a newly
 * deployed bundle while it is hidden, via {@link usePassiveBundleUpdate}.
 * Mounted once at the app root.
 */
export const PassiveBundleUpdate = (): ReactElement | null => {
  usePassiveBundleUpdate();
  return null;
};
