import { type ReactElement } from 'react';

import { ClassicRecordingsScreen, RecordingsScreen } from '@/src/features/recordings';
import { useFlag } from '@/src/flags';

/** Route shell. Both screens own their header, so neither takes the `SpacesTabScreen` wrapper. */
export default function Screen(): ReactElement {
  return useFlag('ui.recordings') ? <RecordingsScreen /> : <ClassicRecordingsScreen />;
}
