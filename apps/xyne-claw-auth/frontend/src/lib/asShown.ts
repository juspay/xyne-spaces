import { visibleText } from "../../../../../packages/xyne-claw-shared/src/flow/job-approval";

/** `value` as an admin reads it before approving: in every text, characters that don't show are written out. */
export function asShown<T>(value: T): T {
  if (typeof value === "string") return visibleText(value.replace(/\r\n/g, "\n")) as T;
  if (Array.isArray(value)) return value.map(asShown) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [asShown(k), asShown(v)])) as T;
  return value;
}
