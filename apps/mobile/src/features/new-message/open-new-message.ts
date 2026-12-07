import type { Href, ImperativeRouter as Router } from 'expo-router';

import { isFlagOn } from '@/src/flags';

/**
 * Opens the full-screen new-message flow, if it is switched on in Beta.
 *
 * Returns whether it did, so each entry point keeps its own sheet as the
 * fallback while the flag is off: `if (!openNewMessageScreen(router)) openSheet()`.
 */
export function openNewMessageScreen(router: Router): boolean {
  if (!isFlagOn('ui.newMessage')) return false;
  // Singular: a quick double tap opens the flow once.
  router.push('/new-message' as Href, { dangerouslySingular: true });
  return true;
}
