import { useState } from 'react';

import { isChatV3Enabled } from '@/src/features/chat/v3/flag';
import { isFlagOn } from '@/src/flags';

/**
 * Whether the redesigned conversation screens (`ui.conversation`) show. Chat
 * v3 takes precedence. Pinned per mount like the flags it reads: components
 * use `useConversationUi`.
 */
export const isConversationUi = (): boolean => isFlagOn('ui.conversation') && !isChatV3Enabled();

/** `isConversationUi`, read once and pinned for the component's mount. */
export function useConversationUi(): boolean {
  return useState(isConversationUi)[0];
}
