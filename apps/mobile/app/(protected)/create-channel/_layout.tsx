import { Stack } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { resetCreateChannelDraft } from '@/src/features/create-channel';

/**
 * Creating a channel: who is in it, then what it is. Its own stack, so the
 * second step's back goes to the first with the picks intact, and the flow
 * closes as one route when the channel is made.
 */
export default function CreateChannelLayout(): ReactElement {
  // The draft outlives neither screen: closing the flow, however, empties it.
  useEffect(() => resetCreateChannelDraft, []);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name='index' />
      <Stack.Screen name='details' />
    </Stack>
  );
}
