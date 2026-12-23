import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { setTextHashKey, textHash } from '../dist/extract.js';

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

describe('textHash for storage: text that holds a DLP token', () => {
  const TOKEN = 'dlp1.PHONE.form_value.fev_9.Zr8Wq2LmT5vNx0AeQ4tL9w.k8Jd3fA9Lq2XwP0s7Hn4Bv6Cm1Zy5Rt8Ue2Io3Qa4Ws';

  it('is not hashed: the writer keeps the stored hash until the DLP scan sets the fingerprint', async () => {
    const { textHashForStorage, TEXT_HASH_KEEP, extractTextHashes, EXTRACTORS } = await import('../dist/extract.js');
    setTextHashKey(KEY);
    assert.equal(textHashForStorage('9876543210'), nodeHmac('9876543210'));
    assert.equal(textHashForStorage(`⟦${TOKEN}⟧`), TEXT_HASH_KEEP);
    assert.equal(textHashForStorage(`Alt: ⟦${TOKEN}⟧ (home)`), TEXT_HASH_KEEP);
    // a card marker holds no token: it is hashed as ordinary text
    assert.equal(textHashForStorage('⟦dlp1-redacted.CARD.1234⟧'), nodeHmac('⟦dlp1-redacted.CARD.1234⟧'));
    assert.notEqual(TEXT_HASH_KEEP, null);
    assert.equal(/^[0-9a-f]{64}$/.test(TEXT_HASH_KEEP), false);
    assert.deepEqual(extractTextHashes(JSON.stringify({ a: 'x', b: `⟦${TOKEN}⟧`, c: ' ' })), { a: nodeHmac('x'), b: TEXT_HASH_KEEP });
    if (EXTRACTORS) {
      assert.equal(EXTRACTORS.textHash({ raw: `⟦${TOKEN}⟧` }), TEXT_HASH_KEEP);
      assert.equal(EXTRACTORS.textHash({ raw: '  ' }), null);
    }
  });
});
