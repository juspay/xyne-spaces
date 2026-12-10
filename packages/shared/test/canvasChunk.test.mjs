import test from 'node:test';
import assert from 'node:assert/strict';

import { CANVAS_CHUNK_PREFIX, canvasChunkAad, isCanvasChunk, openCanvasChunk } from '../dist/crypto/canvasBlob.js';
import { openCanvasContentKeys } from '../dist/crypto/canvasKeys.js';

// The chunk case of the cross-language canvas vectors (encryption-rust tests/fixtures/canvas_vectors.json).
const vector = {
  keyHex: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
  canvasId: 'canvas-fixture-1',
  aad: 'canvas-chunk/v1|canvas-fixture-1',
  plaintext: '# Roadmap 🚀\n\nShip the search fix',
  data: 'YGFiY2RlZmdoaWpryfvJOtok7g4MNgm06A3LSXUd4PmkEFq8g9LlDQ6RnyjU8EArT6BHDDT9sF3jHNgQD8H6',
};

test('a canvas search chunk opens with the canvas key and is bound to its canvas', async () => {
  const key = Buffer.from(vector.keyHex, 'hex').toString('base64');
  const keys = await openCanvasContentKeys(JSON.stringify({ canvasId: vector.canvasId, key }), vector.canvasId);
  const chunk = CANVAS_CHUNK_PREFIX + vector.data;
  assert.equal(canvasChunkAad(vector.canvasId), vector.aad);
  assert.ok(isCanvasChunk(chunk));
  assert.ok(!isCanvasChunk(vector.plaintext));
  assert.equal(await openCanvasChunk(keys, vector.canvasId, chunk), vector.plaintext);
  await assert.rejects(openCanvasChunk(keys, 'canvas-other', chunk));
});
