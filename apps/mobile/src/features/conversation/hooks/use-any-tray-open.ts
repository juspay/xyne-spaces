import { useSyncExternalStore } from 'react';

import { anyTrayOpen, subscribeOpenTrays } from '../model/open-trays';

/** Whether any tray card is up (see `trayOpened`). */
export function useAnyTrayOpen(): boolean {
  return useSyncExternalStore(subscribeOpenTrays, anyTrayOpen, anyTrayOpen);
}
