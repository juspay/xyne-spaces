import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { runComposeTemplate } from '../dist/index.js';

test('hmacSha256Hex signs the exact bytes with the key', async () => {
  const body = Buffer.from('{"action":"opened","n":1}\n');
  const hex = await runComposeTemplate('hmacSha256Hex', { key: 'signing-secret', messageBase64: body.toString('base64') });
  assert.equal(hex, createHmac('sha256', 'signing-secret').update(body).digest('hex'));
  assert.notEqual(hex, await runComposeTemplate('hmacSha256Hex', { key: 'other', messageBase64: body.toString('base64') }));
});
