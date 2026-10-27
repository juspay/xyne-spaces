import { useEffect } from 'react';

import type { ConversationWindow } from '../data/conversationWindow';
import type { OpenSurface } from '../intent/openIntent.types';
import type { ChatRow } from '../model/chatRow.types';
import { logDataState, noteLive, noteSeedRows, openCycleFor } from './openCycle';

/** What SQLite and sync reported for the open: the seed, the live answer, the data state. */
export const useOpenWindowTelemetry = (
  surface: OpenSurface,
  window: ConversationWindow,
  rows: readonly ChatRow[],
  hasPlaceholder: boolean,
): void => {
  const cycle = openCycleFor(surface);
  const windowRows = window.conversations.length;
  const { isInitialLoadComplete, isLive } = window;

  useEffect(() => {
    if (cycle) noteSeedRows(cycle, windowRows);
    // The rows at the first render are the seed; later ones are not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cycle]);
  useEffect(() => {
    if (cycle && isLive) noteLive(cycle);
  }, [cycle, isLive]);
  useEffect(() => {
    if (!cycle) return;
    logDataState(cycle, {
      windowRows,
      rows: rows.length,
      isLoadComplete: isInitialLoadComplete,
      hasPlaceholder,
    });
    // One event per change of these counts, as V2 logs one per change of its signature.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cycle, windowRows, rows.length, isInitialLoadComplete, isLive, hasPlaceholder]);
};
