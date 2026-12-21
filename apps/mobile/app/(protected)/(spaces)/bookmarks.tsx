import { type ReactElement } from 'react';

import { BookmarksScreen, ClassicBookmarksScreen } from '@/src/features/bookmarks';
import { useFlag } from '@/src/flags';

/**
 * Route shell. Both screens own their header, so neither takes the
 * `SpacesTabScreen` wrapper.
 */
export default function Screen(): ReactElement {
  if (useFlag('ui.bookmarks')) {
    return <BookmarksScreen />;
  }

  return <ClassicBookmarksScreen />;
}
