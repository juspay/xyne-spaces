import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { setTextHashKey, textHash } from '../dist/encryption-transformation/textHash.js';

const KEY = '0f'.repeat(32);
const nodeHmac = text => createHmac('sha256', Buffer.from(KEY, 'hex')).update(text.trim().toLowerCase()).digest('hex');

describe('textHash', () => {
  it('refuses to hash before a key is set (the browser never sets one)', () => {
    assert.throws(() => textHash('Chennai'), /setTextHashKey/);
  });

  it('is the HMAC-SHA256 of the trimmed, lowercased text', () => {
    setTextHashKey(KEY);
    for (const text of ['Chennai', ' chennai ', 'São Paulo', '東京 🚀', '']) assert.equal(textHash(text), nodeHmac(text));
    assert.equal(textHash(' CHENNAI'), textHash('chennai '));
  });
});
