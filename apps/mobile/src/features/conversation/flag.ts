import { useState } from 'react';

import { isFlagOn } from '@/src/flags';

/**
 * Whether the redesigned conversation screens (`ui.conversation`) show. Off while Chat v3 is on
 * (the registry's `overriddenBy`). Pinned per mount like the flag it reads: components use
 * `useConversationUi`.
 */
const isConversationUi = (): boolean => isFlagOn('ui.conversation');

/** `isConversationUi`, read once and pinned for the component's mount. */
export function useConversationUi(): boolean {
  return useState(isConversationUi)[0];
}
