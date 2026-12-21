import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  LIST_RETRY_MS,
  listMarkers,
  type ListMarkerReader,
  type ListMarkerRow,
} from '../services/claw/listMarkers';

/**
 * The opened text behind the markers of the list rows on screen. Pass only rows that are
 * rendered: each conversation's markers are opened once (a device signature per conversation),
 * the list re-renders as they arrive, and a title not written yet is asked for again every
 * `LIST_RETRY_MS` while the list stays mounted.
 */
export function useListMarkers(rows: readonly ListMarkerRow[]): ListMarkerReader {
  const version = useSyncExternalStore(listMarkers.subscribe, listMarkers.version);
  // The rows' content, not their identity: lists rebuild their row arrays on every render.
  const key = useMemo(
    () =>
      rows
        .map(r => `${r.slug}\n${r.conversationId}\n${r.ids.join(',')}\n${r.retryIds?.join(',')}`)
        .join('\n\n'),
    [rows],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `rows`.
  const stable = useMemo(() => rows, [key]);

  useEffect(() => {
    if (stable.length > 0) void listMarkers.open(stable);
  }, [stable]);

  // Read on every render: it changes with the store, which re-renders this hook.
  const waiting = listMarkers.waiting(stable);
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval((): void => {
      void listMarkers.open(stable);
    }, LIST_RETRY_MS + 500);
    return (): void => window.clearInterval(timer);
  }, [stable, waiting]);

  return useMemo(
    () => ({ text: listMarkers.text, state: listMarkers.state }),
    // A new reader whenever something was opened, so memos reading through it recompute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version],
  );
}
