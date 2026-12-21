import { useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';

import { CallDetailScreen, CallDetailV2Screen } from '@/src/features/call-detail';
import { useFlag } from '@/src/flags';

/** Full call detail for an ended call. `callId` is the call row id (Call.id). */
export default function CallDetailRoute(): ReactElement {
  const { callId } = useLocalSearchParams<{ callId: string }>();
  const redesign = useFlag('ui.calls');
  return redesign ? (
    <CallDetailV2Screen callId={callId ?? ''} />
  ) : (
    <CallDetailScreen callId={callId ?? ''} />
  );
}
