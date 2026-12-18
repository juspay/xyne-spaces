import { useState } from 'react';

import { isFlagOn } from '@/src/flags';

/** Whether the redesigned search screen (`ui.search`) shows, read once and pinned for the mount. */
export function useSearchUi(): boolean {
  return useState(() => isFlagOn('ui.search'))[0];
}
