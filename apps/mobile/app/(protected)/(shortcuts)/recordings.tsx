import { router } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { ClassicRecordingsScreen } from '@/src/features/recordings';
import { useFlag } from '@/src/flags';

/**
 * Route. With the new Recordings screen on, every way here that is not the
 * bottom bar (the user guide, a thread's Take notes, the recording widget and
 * Live Activity) lands on its tab in the Spaces shell instead.
 */
export default function RecordingsRoute(): ReactElement | null {
  const isNew = useFlag('ui.recordings');

  // Back to the shell already under this screen, rather than a second shell in its place.
  useEffect(() => {
    if (isNew) router.dismissTo('/(protected)/(spaces)/recordings');
  }, [isNew]);

  return isNew ? null : <ClassicRecordingsScreen />;
}
