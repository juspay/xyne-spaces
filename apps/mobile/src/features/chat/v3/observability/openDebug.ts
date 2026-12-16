import { useEffect } from 'react';

import { markOpen } from '../local/perf/timeline';

type Snapshot = Record<string, number | string>;

/** Dev diagnostics: logs one `[chat-open]` line each time this stage's snapshot changes. */
export function useOpenDebug(openId: string, stage: string, snapshot: Snapshot): void {
  const key = __DEV__ ? JSON.stringify(snapshot) : '';
  useEffect(() => {
    if (__DEV__) markOpen(openId, stage, snapshot);
    // The serialized snapshot is the dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, stage, key]);
}

export const markOpenTransition = (
  openId: string,
  from: string,
  to: string,
  action: string,
): void => {
  if (__DEV__ && from !== to) markOpen(openId, `state-${to}`, { from, action });
};
