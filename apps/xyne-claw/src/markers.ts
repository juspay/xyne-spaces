/** Reference markers (`⟦ref:r_…⟧`, data-plane.ts) in text claw handles. Pure. */

const REF_ID = "r_[0-9a-f]{24}";
export const MARKER_RE = new RegExp(`⟦ref:(${REF_ID})⟧`, "g");
const ONE_MARKER_RE = new RegExp(`⟦ref:${REF_ID}⟧`);
const WHOLE_MARKER_RE = new RegExp(`^⟦ref:(${REF_ID})⟧$`);
const REF_ID_RE = new RegExp(`^${REF_ID}$`);

export const isRefId = (s: string): boolean => REF_ID_RE.test(s);

export const hasMarker = (text: string): boolean => ONE_MARKER_RE.test(text);

/** The reference id when `text` is exactly one marker (surrounding whitespace aside), else undefined. */
export function refOf(text: string): string | undefined {
  return WHOLE_MARKER_RE.exec(text.trim())?.[1];
}

/** Calls `fn` for each marker in every string inside `value` (strings, arrays, objects). */
export function forEachMarker(value: unknown, fn: (ref: string, marker: string) => void): void {
  if (typeof value === "string") {
    for (const m of value.matchAll(MARKER_RE)) fn(m[1]!, m[0]);
  } else if (Array.isArray(value)) {
    for (const v of value) forEachMarker(v, fn);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) forEachMarker(v, fn);
  }
}

/** `text.slice(start, end)`, except a marker the cut would split is left out whole. */
export function sliceOutsideMarkers(text: string, start: number, end: number = text.length): string {
  const at = (i: number) => (i < 0 ? Math.max(0, text.length + i) : Math.min(i, text.length));
  let s = at(start);
  let e = at(end);
  for (const m of text.matchAll(MARKER_RE)) {
    const a = m.index;
    const b = a + m[0].length;
    if (a < s && s < b) s = b;
    if (a < e && e < b) e = a;
  }
  return e > s ? text.slice(s, e) : "";
}
