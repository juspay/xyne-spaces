import { useCallback, useRef, type RefObject } from 'react';

import type { LandingTarget, OpenState } from '../machine/openState';
import type { ChatRow } from '../model/chatRow.types';
import { keyExtractor } from '../model/rowType';
import { shouldRestorePosition, type ScrollMode } from './anchoring';
import { lockedRowIdFor } from './landing';

/** LegendList's per-row question: keep this row where it is while rows above it change? */
export const useRestorePosition = ({
  modeRef,
  distanceRef,
  status,
  rows,
  target,
}: {
  modeRef: RefObject<ScrollMode>;
  distanceRef: RefObject<number>;
  status: OpenState['status'];
  rows: readonly ChatRow[];
  target: LandingTarget | null;
}): ((item: ChatRow) => boolean) => {
  const statusRef = useRef(status);
  statusRef.current = status;
  const lockedRef = useRef<string | null>(null);
  lockedRef.current = target ? lockedRowIdFor(rows, target) : null;
  return useCallback(
    (item: ChatRow): boolean =>
      shouldRestorePosition({
        mode: modeRef.current,
        status: statusRef.current,
        rowId: keyExtractor(item),
        isDateRow: item.type === 'date',
        lockedRowId: lockedRef.current,
        distanceFromBottomPx: distanceRef.current,
      }),
    [distanceRef, modeRef],
  );
};
