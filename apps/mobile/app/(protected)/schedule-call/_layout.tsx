import { Stack } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { resetScheduleInvitees } from '@/src/features/calls';

/**
 * Scheduling a call: the form, and the picker for who it invites. Its own
 * stack, so the picker goes back to the form with the picks in place, and the
 * flow closes as one route.
 */
export default function ScheduleCallLayout(): ReactElement {
  // The invite list outlives no screen: closing the flow, however, empties it.
  useEffect(() => resetScheduleInvitees, []);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name='index' />
      <Stack.Screen name='invite' />
    </Stack>
  );
}
