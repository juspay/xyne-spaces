import { useEffect, useState } from 'react';

/**
 * Removals that cannot be undone on the server (deleting a draft, cancelling
 * a scheduled message, dismissing Twin's suggestion): the card goes at once,
 * and the removal itself only runs once its toast has gone without an Undo.
 */
export type PendingRemovals = {
  /** Hides `id` and keeps `commit` for later. */
  hide: (id: string, commit: () => void) => void;
  /** Undo, or a removal that failed: shows it again, and drops its removal if still waiting. */
  restore: (id: string) => void;
  /** Runs its removal, if it is still waiting. */
  commit: (id: string) => void;
  /** Runs every waiting removal: the screen is going. */
  flush: () => void;
};

/**
 * The removals and the ids they hide; `onChange` hears every change to the
 * ids. A committed id stays hidden, so a row the server has not dropped yet
 * does not come back.
 */
export const createPendingRemovals = (
  onChange: (hidden: ReadonlySet<string>) => void,
): PendingRemovals => {
  const waiting = new Map<string, () => void>();
  const hidden = new Set<string>();
  const changed = (): void => onChange(new Set(hidden));

  const commit = (id: string): void => {
    const run = waiting.get(id);
    if (!run) return;
    waiting.delete(id);
    run();
  };

  return {
    hide: (id, run): void => {
      waiting.set(id, run);
      hidden.add(id);
      changed();
    },
    restore: (id): void => {
      waiting.delete(id);
      if (hidden.delete(id)) changed();
    },
    commit,
    flush: (): void => {
      for (const id of [...waiting.keys()]) commit(id);
    },
  };
};

/** The screen's pending removals and the ids they hide; whatever is still waiting runs on unmount. */
export function usePendingRemovals(): { hidden: ReadonlySet<string>; removals: PendingRemovals } {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [removals] = useState(() => createPendingRemovals(setHidden));
  useEffect(() => (): void => removals.flush(), [removals]);
  return { hidden, removals };
}
