const owned = new Set<string>();

/** The user took the scroll of the open of `intentKey` (a drag, a jump): nothing may move it now. */
export const noteUserOwnership = (intentKey: string): void => {
  owned.add(intentKey);
};

/** A fresh resolve is a fresh open: the user has not touched it yet. */
export const clearUserOwnership = (intentKey: string): void => {
  owned.delete(intentKey);
};

export const hasUserOwnership = (intentKey: string): boolean => owned.has(intentKey);
