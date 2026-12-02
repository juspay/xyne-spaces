import { useEffect, useState } from 'react';

const carried = new Map<string, unknown>();

export function useCarryOver<T extends string | null>(slot: string, value: T): T {
  const [shown, setShown] = useState<T>(() =>
    carried.has(slot) ? (carried.get(slot) as T) : value,
  );

  useEffect(() => {
    carried.set(slot, value);
  }, [slot, value]);

  useEffect(() => {
    if (shown === value) return undefined;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setShown(value));
    });
    return (): void => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [shown, value]);

  return shown;
}
