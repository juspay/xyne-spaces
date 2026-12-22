import { router } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { ClassicThreadsScreen } from '@/src/features/threads';
import { useFlag } from '@/src/flags';

/**
 * Route. With the new Threads screen on, every way here that is not the
 * bottom bar (More, the user guide) lands on its tab in the Spaces shell instead.
 */
export default function ThreadsRoute(): ReactElement | null {
  const isNew = useFlag('ui.threads');

  // Back to the shell already under this screen, rather than a second shell in its place.
  useEffect(() => {
    if (isNew) router.dismissTo('/(protected)/(spaces)/threads');
  }, [isNew]);

  return isNew ? null : <ClassicThreadsScreen />;
}
