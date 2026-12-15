import { useLayoutEffect, useRef } from 'react';

import { logger } from '@/src/observability/logging/appLogger';
import { LOTUS_LIST_OPEN, type AppLogEventMap } from '@/src/observability/logging/events';

type List = AppLogEventMap[typeof LOTUS_LIST_OPEN]['list'];
type Source = 'local' | 'zero';

/**
 * Logs `lotus_list_open` once per mount, when the list's first rows are about to paint (a layout
 * effect: before that frame): where they came from and how long after mount. With Chat V3 off it
 * is the V2 baseline the comparison dashboard reads.
 */
export function useReportListOpen(list: List, source: Source, rows: number): void {
  const mountedAt = useRef(performance.now());
  const logged = useRef(false);
  useLayoutEffect(() => {
    if (logged.current || rows === 0) return;
    logged.current = true;
    const firstPaintMs = Math.round(performance.now() - mountedAt.current);
    try {
      logger.info(LOTUS_LIST_OPEN, { list, source, firstPaintMs, rows });
    } catch {
      // Telemetry must never break the list.
    }
  }, [list, rows, source]);
}
