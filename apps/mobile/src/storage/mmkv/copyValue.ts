import type { createMMKV } from 'react-native-mmkv';

type MmkvStore = ReturnType<typeof createMMKV>;

export function copyMmkvValue(source: MmkvStore, destination: MmkvStore, key: string): void {
  // Stored without their type: a whole number, and false, also read as an empty text.
  const value = source.getString(key) || (source.getNumber(key) ?? source.getBoolean(key));
  if (value !== undefined) destination.set(key, value);
}
