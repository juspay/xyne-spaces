import { getBoolean, setBoolean } from '@/src/services/localStorage';

const STORAGE_KEY = '@lotus_chat:local_enabled';

let snapshot: boolean | null = null;

/** Local-first chat history, default off. Takes effect on next app start. */
export const isChatLocalEnabled = (): boolean => {
  snapshot ??= getBoolean(STORAGE_KEY) ?? false;
  return snapshot;
};

export const setChatLocalEnabled = (enabled: boolean): void => {
  snapshot = enabled;
  setBoolean(STORAGE_KEY, enabled);
};
