import type { Href, ImperativeRouter as Router } from 'expo-router';

import { isFlagOn } from '@/src/flags';

/**
 * Opens the full-screen create-channel flow, if it is switched on in Beta.
 *
 * Returns whether it did, so each entry point keeps its own sheet as the
 * fallback while the flag is off: `if (!openCreateChannelScreen(router)) openSheet()`.
 */
export function openCreateChannelScreen(router: Router): boolean {
  if (!isFlagOn('ui.createChannel')) return false;
  // Singular: a quick double tap opens the flow once.
  router.push('/create-channel' as Href, { dangerouslySingular: true });
  return true;
}
