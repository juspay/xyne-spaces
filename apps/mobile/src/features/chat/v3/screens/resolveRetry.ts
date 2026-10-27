const epochs = new Map<string, number>();
const listeners = new Set<() => void>();

/** Asks the open of `intentKey` to resolve its location again (Try again after a timeout). */
export const bumpResolveEpoch = (intentKey: string): void => {
  epochs.set(intentKey, (epochs.get(intentKey) ?? 0) + 1);
  listeners.forEach(listener => listener());
};

export const resolveEpoch = (intentKey: string): number => epochs.get(intentKey) ?? 0;

export const subscribeResolveEpoch = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * A singular push reuses this hook's state for another open: the stored result answers only
 * the open and attempt it was made for.
 */
export const resolveFor = <T>(
  stored: { openKey: string; epoch: number; result: T } | null,
  openKey: string,
  epoch: number,
): T | null => (stored?.openKey === openKey && stored.epoch === epoch ? stored.result : null);
