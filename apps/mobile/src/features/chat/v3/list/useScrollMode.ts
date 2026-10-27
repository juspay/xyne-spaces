import { useLayoutEffect, useReducer, useRef, type Dispatch, type RefObject } from 'react';

import type { LandingTarget } from '../machine/openState';
import {
  initialScrollMode,
  reduceScrollMode,
  type ScrollMode,
  type ScrollModeEvent,
} from './anchoring';

/** Who owns the scroll position, retargeted when the landing's kind changes. */
export const useScrollMode = (
  target: LandingTarget | null,
): { modeRef: RefObject<ScrollMode>; dispatchMode: Dispatch<ScrollModeEvent> } => {
  const [mode, dispatchMode] = useReducer(
    reduceScrollMode,
    target ?? { kind: 'tail' as const },
    initialScrollMode,
  );
  const targetKind = target?.kind ?? 'tail';
  const lastKindRef = useRef(targetKind);
  useLayoutEffect(() => {
    if (lastKindRef.current === targetKind) {
      return;
    }
    lastKindRef.current = targetKind;
    dispatchMode({ type: 'retarget', targetKind });
  }, [targetKind]);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  return { modeRef, dispatchMode };
};
