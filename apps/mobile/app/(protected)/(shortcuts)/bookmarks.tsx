import { Redirect, useLocalSearchParams } from 'expo-router';
import { type ReactElement } from 'react';

import { ClassicBookmarksScreen } from '@/src/features/bookmarks';
import { useFlag } from '@/src/flags';

/**
 * Route. With the new Bookmarks screen on, every way here (a reminder
 * notification, the user guide, a deep link) lands on it in the Spaces shell
 * instead, with the message a notification is about.
 */
export default function BookmarksRoute(): ReactElement {
  const { messageId } = useLocalSearchParams<{ messageId?: string | string[] }>();
  const targetMessageId = Array.isArray(messageId) ? messageId[0] : messageId;

  if (useFlag('ui.bookmarks')) {
    return (
      <Redirect
        href={{
          pathname: '/(protected)/(spaces)/bookmarks',
          params: targetMessageId ? { messageId: targetMessageId } : {},
        }}
      />
    );
  }

  return <ClassicBookmarksScreen />;
}
