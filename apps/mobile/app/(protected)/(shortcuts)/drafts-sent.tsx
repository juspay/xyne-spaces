import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, type ReactElement } from 'react';

import { ClassicDraftsSentScreen } from '@/src/features/drafts-sent';
import { useFlag } from '@/src/flags';

/**
 * Route. With the new Drafts & Sent screen on, every way here (the user
 * guide, More, the composer's scheduled banner) lands on it in the Spaces
 * shell instead, with the tab it asked for.
 */
export default function DraftsSentRoute(): ReactElement | null {
  const { tab } = useLocalSearchParams<{ tab?: string | string[] }>();
  const targetTab = Array.isArray(tab) ? tab[0] : tab;
  const isNew = useFlag('ui.draftsSent');

  useEffect(() => {
    if (!isNew) return;
    router.replace({
      pathname: '/(protected)/(spaces)/drafts-sent',
      params: targetTab ? { tab: targetTab } : {},
    });
  }, [isNew, targetTab]);

  return isNew ? null : <ClassicDraftsSentScreen />;
}
