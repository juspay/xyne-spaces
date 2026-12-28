import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GATEWAY_ANSWERS } from '../dist/contract/gateway-answers.js';

test("a room's metadata comes back sealed, so merging into it keeps what is there", () => {
  const { sourceToDerived } = GATEWAY_ANSWERS.livekitRoomMetadata.contract;
  assert.deepEqual(sourceToDerived['rooms[].metadata'], {});
});
