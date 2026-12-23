import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { dispatchedClawRuns } from '@/services/dispatchedClawRuns';
import { YSWEET_XML_FRAGMENT } from '@/utils/ysweetUtils';

/** The desk canvas runs waiting for a result, by canvas and the text it had at dispatch. */
const runs = dispatchedClawRuns('desk-canvas:run:');

/** Blocks every BlockNote doc has, or an open editor adds on its own (an empty last paragraph). */
const PLAIN_NODES = new Set(['blockGroup', 'blockContainer', 'paragraph']);

/**
 * A hash of what the live doc holds: its text and its blocks that aren't paragraphs. Opening the canvas doesn't
 * change it, typing does. A keyed doc's letters are encrypted, and compare all the same.
 */
export function canvasTextHash(state: Uint8Array): string {
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (node instanceof Y.XmlText) {
      if (node.length > 0) parts.push(node.toString());
      return;
    }
    if (node instanceof Y.XmlElement && !PLAIN_NODES.has(node.nodeName)) parts.push(`<${node.nodeName}>`);
    if (node instanceof Y.XmlFragment) node.toArray().forEach(walk);
  };
  walk(doc.getXmlFragment(YSWEET_XML_FRAGMENT));
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Records a new run, before it is dispatched, and returns its id. `state` is the canvas's live doc. */
export const registerDeskCanvasRun = (canvasId: string, state: Uint8Array): Promise<string> =>
  runs.register(canvasId, canvasTextHash(state));

/** Takes a pending run for its result, while the canvas still has its text from dispatch; true for one caller only. */
export const claimDeskCanvasRun = (runId: string, canvasId: string, state: Uint8Array): Promise<boolean> =>
  runs.claim(runId, canvasId, canvasTextHash(state));

/** Puts a claimed run back when its result could not be written, so it can be sent again. */
export const releaseDeskCanvasRun = (runId: string, canvasId: string, state: Uint8Array): Promise<void> =>
  runs.release(runId, canvasId, canvasTextHash(state));
