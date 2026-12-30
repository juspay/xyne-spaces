import type { TagMethod } from '@xyne/shared';

import type { CanvasBlock } from './canvas-document';

/** Opened call notes, keyed `${canvasId}:${nonce}` — a regenerated summary reuses its canvas id. */
export const canvasDocumentCache = new Map<string, CanvasBlock[]>();

/** Label id → name + method, shared across mounts so reopening a call never refetches. */
export const callLabelCache = new Map<string, { name: string; method: TagMethod }>();
export const callLabelsInFlight = new Map<string, Promise<void>>();

/**
 * Empties the call notes and label names kept in memory: they belong to the account and
 * workspace being left, at sign-out and when the workspace changes.
 */
export function clearCallDetailCaches(): void {
  canvasDocumentCache.clear();
  callLabelCache.clear();
  callLabelsInFlight.clear();
}
