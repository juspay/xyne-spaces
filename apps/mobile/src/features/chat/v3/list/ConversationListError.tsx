import { type ReactElement } from 'react';
import { View } from 'react-native';

import { useKeyboardHeight } from '@/src/hooks/useKeyboardHeight';

import type { OpenFailure } from '../types/openFailure';
import { composerInsetPx } from './ConversationListChrome';
import { ListError } from './ListError';

/** The error in the list's place, above the composer the list reserves room for. */
export function ConversationListError({
  failure,
  onRetry,
  onOpenLatest,
  composerReserve,
}: {
  failure: OpenFailure;
  onRetry: () => void;
  onOpenLatest: () => void;
  composerReserve: number | { value: number };
}): ReactElement {
  // The composer rides above an open keyboard, so the error clears both.
  const keyboardHeight = useKeyboardHeight();
  return (
    <View
      className='absolute left-0 right-0 top-0 bg-chat-screen'
      style={{ bottom: composerInsetPx(composerReserve) + keyboardHeight }}
    >
      <ListError failure={failure} onRetry={onRetry} onOpenLatest={onOpenLatest} />
    </View>
  );
}
