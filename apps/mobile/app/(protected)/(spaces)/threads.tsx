import { type ReactElement } from 'react';

import { ClassicThreadsScreen, ThreadsScreen } from '@/src/features/threads';
import { useFlag } from '@/src/flags';

/** Route shell. Both screens own their header, so neither takes the `SpacesTabScreen` wrapper. */
export default function Screen(): ReactElement {
  return useFlag('ui.threads') ? <ThreadsScreen /> : <ClassicThreadsScreen />;
}
