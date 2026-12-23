// A Brain file's extract as the transformer answers it (its packExtract, packages/transform/src/utils/brain/answer.ts): the
// encryption service encrypts every string of `chunks` and passes the rest on as it is, so all written text is in
// `chunks`, and `brain.texts` says which is which by position. `brain.plain` is what the backend may read, checked there.

/** Field name → the position of its text in `chunks`, or of each of a list's. A field with no text is left out. */
export type BrainTexts = Record<string, number | number[]>;

export interface BrainAnswer {
  chunks: string[];
  brain: { plain: Record<string, unknown>; texts: BrainTexts };
}

/** The extract an answer holds, its texts as they came back (encrypted). Throws when a text is missing. */
export function unpackExtract(answer: BrainAnswer): { chunks: string[]; plain: Record<string, unknown>; sealed: Record<string, string | string[]> } {
  const at = (index: number): string => {
    const value = answer.chunks[index];
    if (value === undefined) throw new Error("brain: an extract's text is missing");
    return value;
  };
  const { chunks, ...fields } = answer.brain.texts;
  const sealed = Object.fromEntries(Object.entries(fields).map(([name, index]) => [name, Array.isArray(index) ? index.map(at) : at(index)]));
  return { chunks: Array.isArray(chunks) ? chunks.map(at) : [], plain: answer.brain.plain, sealed };
}
