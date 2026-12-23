/** Reference markers (`⟦ref:r_…⟧`, data-plane.ts) in text claw handles. Pure. */

import { REF_MARKER_RE, refIdOf } from "xyne-claw-shared/text-refs";

export {
  REF_MARKER_RE,
  TEXT_MARKER_RE,
  collectRefMarkers,
  collectTextMarkers,
  fillTextMarkers,
  isTextId,
  isTextMarker,
  parseTextMarker,
  sliceOutsideMarkers,
  textMarker,
} from "xyne-claw-shared/text-refs";

// search() ignores the global regex's lastIndex.
export const hasMarker = (text: string): boolean => text.search(REF_MARKER_RE) >= 0;

/** The reference id when `text` is exactly one marker (surrounding whitespace aside), else undefined. */
export function refOf(text: string): string | undefined {
  return refIdOf(text.trim());
}
