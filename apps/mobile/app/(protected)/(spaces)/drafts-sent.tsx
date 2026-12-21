import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState, type ReactElement } from 'react';

import {
  ClassicDraftsSentScreen,
  DraftsSentScreen,
  parseDraftsSentView,
  setDraftsSentView,
} from '@/src/features/drafts-sent';
import { useFlag } from '@/src/flags';

/**
 * Route shell. Both screens own their header, so neither takes the
 * `SpacesTabScreen` wrapper. A `tab` param (a link, the composer's scheduled
 * banner) is applied before the new screen mounts, so its pager starts on
 * that tab rather than sliding to it.
 */
export default function Screen(): ReactElement | null {
  const { tab } = useLocalSearchParams<{ tab?: string | string[] }>();
  const targetTab = Array.isArray(tab) ? tab[0] : tab;
  const isNew = useFlag('ui.draftsSent');
  const [appliedTab, setAppliedTab] = useState<string>();

  useEffect(() => {
    if (!isNew || !targetTab) return;
    setDraftsSentView(parseDraftsSentView(targetTab));
    setAppliedTab(targetTab);
    router.setParams({ tab: undefined });
  }, [isNew, targetTab]);

  if (!isNew) return <ClassicDraftsSentScreen />;
  return targetTab && targetTab !== appliedTab ? null : <DraftsSentScreen />;
}
