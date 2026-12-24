import { useRef } from 'react';

/**
 * Radix called `onValueChange` only when the chosen value differed from the current one; Base UI also
 * calls it when the row that is already selected is picked again (mouse or Enter). Call sites save on
 * that callback, so a re-pick would send an unchanged save. This returns the callback with that case
 * skipped: against `value` when the select is controlled, else against the last value it reported.
 */
export function useDistinctValueChange(
  value: string | undefined,
  defaultValue: string | undefined,
  onValueChange: ((next: string) => void) | undefined,
): (next: string) => void {
  const uncontrolled = useRef(defaultValue ?? '');
  return (next: string): void => {
    if (value !== undefined) {
      if (next === value) return;
    } else {
      if (next === uncontrolled.current) return;
      uncontrolled.current = next;
    }
    onValueChange?.(next);
  };
}
