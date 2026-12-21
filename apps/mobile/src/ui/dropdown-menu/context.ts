import { createContext, useContext, type ReactNode } from 'react';
import type { DerivedValue, SharedValue } from 'react-native-reanimated';

import type { MenuPlacement, Rect } from './placement';

/** A row's top and bottom, measured from the top of the menu. */
export type ItemSpan = { top: number; bottom: number };

/**
 * The morph's state on the UI thread. One clock drives it; everything else is
 * read from that clock or measured once per open.
 */
export type MenuMotion = {
  /** Seconds since the current open or close started. */
  clock: SharedValue<number>;
  /** Whether the clock is running an open (true) or a close. */
  opening: SharedValue<boolean>;
  /** The menu's size, 0–1, when the clock started: where an interrupted morph carries on from. */
  from: SharedValue<number>;
  /** 1 while the menu, or what is left of it, is on screen and the trigger is hidden under it. */
  active: SharedValue<number>;
  /** The trigger, in window coordinates: the morph's start. */
  startRect: SharedValue<Rect>;
  /** The open menu, in window coordinates: the morph's end. */
  endRect: SharedValue<Rect>;
  /** The row under a finger dragging from the trigger, by id; '' for none. */
  highlighted: SharedValue<string>;
  /** Each enabled row's span, by id, for finding the row under a finger. */
  itemSpans: SharedValue<Record<string, ItemSpan>>;
  /** 0 → 1: the width's and the height's way from the trigger's to the menu's. */
  width: DerivedValue<number>;
  height: DerivedValue<number>;
  /** The trigger's squash as the menu settles back into it. */
  wobble: DerivedValue<number>;
};

/** One open, from the trigger's tap to the close finishing. */
export type MenuSession = {
  trigger: Rect;
  /** The trigger's icon, drawn inside the morph as it fades out; null for a bare trigger, which stays. */
  icon: ReactNode;
};

export type MenuPhase = 'closed' | 'open' | 'closing';

export type DropdownMenuState = {
  phase: MenuPhase;
  /** Set while the menu is mounted: from the open until its close finishes. */
  session: MenuSession | null;
  /** Set once the menu has measured itself; the morph starts then. */
  placement: MenuPlacement | null;
  motion: MenuMotion;
  /** Opens from a trigger that has measured itself, or reopens a menu that is closing. */
  open: (trigger: Rect, icon: ReactNode) => void;
  /** Closes with the morph. */
  close: () => void;
  /** Called by the menu once it knows where it goes. */
  begin: (placement: MenuPlacement) => void;
  /** Runs a row's action and closes. */
  select: (id: string) => void;
  /** A row's action, or `null` to forget it. */
  registerItem: (id: string, onSelect: (() => void) | null) => void;
};

const DropdownMenuContext = createContext<DropdownMenuState | null>(null);

export const DropdownMenuProvider = DropdownMenuContext.Provider;

export function useDropdownMenu(component: string): DropdownMenuState {
  const state = useContext(DropdownMenuContext);
  if (state === null) {
    throw new Error(`${component} must be rendered inside <DropdownMenu>`);
  }
  return state;
}
