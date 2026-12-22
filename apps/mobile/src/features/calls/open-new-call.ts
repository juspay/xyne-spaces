import type { Href, ImperativeRouter as Router } from 'expo-router';

import { isFlagOn } from '@/src/flags';

/**
 * Opens the full-screen New call, if the new Calls screen is on in Beta.
 *
 * Returns whether it did, so an entry point keeps the instant-call tray as
 * the fallback while the flag is off: `if (!openNewCallScreen(router)) openTray()`.
 */
export function openNewCallScreen(router: Router): boolean {
  if (!isFlagOn('ui.calls')) return false;
  // Singular: a quick double tap opens it once.
  router.push('/new-call' as Href, { dangerouslySingular: true });
  return true;
}
