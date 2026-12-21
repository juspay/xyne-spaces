import { RecordingDetailScreen } from '@/src/screens/RecordingDetailScreen';
import { useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';

import { RecordingDetail } from '@/src/features/recordings';
import { useFlag } from '@/src/flags';

export default function RecordingDetailRoute(): ReactElement {
  const { recordingId } = useLocalSearchParams<{ recordingId: string }>();
  const isNew = useFlag('ui.recordings');

  return isNew ? (
    <RecordingDetail recordingId={recordingId ?? ''} />
  ) : (
    <RecordingDetailScreen recordingId={recordingId ?? ''} />
  );
}
