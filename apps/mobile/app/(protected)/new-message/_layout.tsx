import { Stack } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { resetGroupDraft } from '@/src/features/new-message';

/**
 * Starting a conversation: a person, or a group in two steps. Its own stack,
 * so the group's second step goes back to the first with the picks intact,
 * and the flow closes as one route when the conversation opens.
 */
export default function NewMessageLayout(): ReactElement {
  // The group outlives no screen: closing the flow, however, empties it.
  useEffect(() => resetGroupDraft, []);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name='index' />
      <Stack.Screen name='group' />
      <Stack.Screen name='group-details' />
    </Stack>
  );
}
