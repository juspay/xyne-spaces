/**
 * The two shape checks the Spaces tools need on stored canvas content. A mirror of
 * @xyne/shared/crypto/canvasBlob, so xyne-claw-shared doesn't depend on @xyne/shared
 * (and, through it, @xyne/spec and @xyne/transform).
 */

/** A sealed canvas body (`canvases.content` when the canvas has a key). */
export type CanvasBlob = { _enc: "v1"; keyVersion?: number; data: string; rev?: number };

/** What `canvases.content` holds: sealed, migrating, or plain BlockNote blocks. */
export type CanvasStoredContent = CanvasBlob | { _migrating: "v1"; legacy: unknown[]; rev?: number } | unknown[];

/** A canvas search chunk as the vespa gateway stores it: `CC:v1|` + blob data. */
export const isCanvasChunk = (v: unknown): v is string => typeof v === "string" && v.startsWith("CC:v1|");

export const isEncryptedBlob = (v: unknown): v is CanvasBlob =>
  typeof v === "object" && v !== null && (v as { _enc?: unknown })._enc === "v1";
