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
