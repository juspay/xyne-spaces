import { Stack } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { resetScheduleFlow } from '@/src/features/calls';

/**
 * Scheduling a call: the form, and the screens it opens to pick who it
 * invites, how it repeats and where its updates go. Its own stack, so each
 * goes back to the form with the picks in place, and the flow closes as one route.
 */
export default function ScheduleCallLayout(): ReactElement {
  // The picks outlive no screen: closing the flow, however, empties them.
  useEffect(() => resetScheduleFlow, []);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name='index' />
      <Stack.Screen name='invite' />
      <Stack.Screen name='repeat' />
      <Stack.Screen name='repeat-custom' />
      <Stack.Screen name='updates-channel' />
    </Stack>
  );
}
