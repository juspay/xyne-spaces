/**
 * The shape check the Spaces tools need on canvas search results. A mirror of
 * @xyne/shared/crypto/canvasBlob, so xyne-claw-shared doesn't depend on @xyne/shared
 * (and, through it, @xyne/spec and @xyne/transform).
 */

/** A canvas search chunk as the vespa gateway stores it: `CC:v1|` + blob data. */
export const isCanvasChunk = (v: unknown): v is string => typeof v === "string" && v.startsWith("CC:v1|");
