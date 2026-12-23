import type { Href, ImperativeRouter as Router } from 'expo-router';

import { isFlagOn } from '@/src/flags';

/**
 * Opens the Schedule call screen, if the new Calls screen is on in Beta.
 * Returns whether it did.
 */
export function openScheduleCallScreen(router: Router): boolean {
  if (!isFlagOn('ui.calls')) return false;
  // Singular: a quick double tap opens it once.
  router.push('/schedule-call' as Href, { dangerouslySingular: true });
  return true;
}
