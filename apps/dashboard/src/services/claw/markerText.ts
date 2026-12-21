/**
 * Reference markers in stored text (`⟦ref:r_…⟧`): finding them and putting opened text in their
 * place. No imports, so anything can read markers without loading what opens them.
 */

/** A reference marker as stored text holds it: `⟦ref:r_…⟧`. */
const MARKER = /⟦ref:(r_[0-9a-f]{24})⟧/g;
const WHOLE_MARKER = /^⟦ref:(r_[0-9a-f]{24})⟧$/;

/** The ids of the references `text` holds markers of, each once. */
export function markerIds(text: string | null | undefined): string[] {
  if (!text?.includes('⟦ref:')) return [];
  return [...new Set([...text.matchAll(MARKER)].map(m => m[1]!))];
}

/** The reference id of `text` when the whole string is one marker. */
export function wholeMarkerId(text: string | null | undefined): string | undefined {
  return text ? WHOLE_MARKER.exec(text)?.[1] : undefined;
}

/** `text` with each marker replaced by what `read` has for its id; none when one is missing. */
export function fillMarkers(
  text: string,
  read: (id: string) => string | undefined,
): string | undefined {
  let complete = true;
  const filled = text.replace(MARKER, (marker, id: string) => {
    const opened = read(id);
    if (opened === undefined) complete = false;
    return opened ?? marker;
  });
  return complete ? filled : undefined;
}
