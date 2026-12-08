import { UnreadableString } from '@xyne/shared';

/** Whether `value` holds a sealed value anywhere inside (a decision's state or questions). */
export function holdsBox(value: unknown, seen: WeakSet<object> = new WeakSet()): boolean {
  if (value instanceof UnreadableString) return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((item) => holdsBox(item, seen));
}
