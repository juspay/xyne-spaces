import test from 'node:test';
import assert from 'node:assert/strict';

import { parseOpenedTranscript, SealedTranscriptError, sealedTranscriptKeyId } from '../dist/crypto/sealed-transcript.js';
import { openFileContainer } from '../dist/crypto/file-container.js';
import { readFileSync } from 'node:fs';

// The viewer gets a call's sealed transcript as any encrypted file (re-encrypted by the
// encryption service for its transit key, decrypted by the file interceptor); this parses the
// plaintext. The cross-language vector at the end (test/vectors) is also checked by the agent's
// private xyne_object_crypto and the encryption service.

const enc = s => new TextEncoder().encode(s);

test('parses the agent transcript JSON', () => {
  const stats = { entryCount: 2, segmentCount: 2, speakerCount: 2, charCount: 9, durationSeconds: 40, firstTimestamp: 10, lastTimestamp: 50 };
  const formatted = '[00:00] Asha: hi\n[00:40] Ravi: bye\n';
  const numbered = '[1] [00:00] Asha: hi\n[2] [00:40] Ravi: bye\n';
  const opened = parseOpenedTranscript(enc(JSON.stringify({ entries: [{ user: 'Asha', text: 'hi', timestamp: 10 }], formatted, numbered, stats })));
  assert.equal(opened.formatted, formatted);
  assert.equal(opened.numbered, numbered);
  assert.deepEqual(opened.stats, stats);
  assert.equal(opened.entries[0].text, 'hi');
});

test('fills missing fields and refuses what is not a transcript, without echoing it', () => {
  const opened = parseOpenedTranscript(enc('{}'));
  assert.deepEqual(opened, { entries: [], formatted: '', numbered: '', stats: {} });
  assert.throws(() => parseOpenedTranscript(enc('secret words')), err => err instanceof SealedTranscriptError && !/secret/.test(err.message));
  assert.throws(() => parseOpenedTranscript(enc('null')), SealedTranscriptError);
});

test('the key id names the call', () => {
  assert.equal(sealedTranscriptKeyId('room-1'), 'transcript:room-1');
});

test("opens the cross-language vector (the agent's package and the encryption service check it too)", async () => {
  const v = JSON.parse(readFileSync(new URL('./vectors/xef1_transcript.json', import.meta.url), 'utf8'));
  const key = await crypto.subtle.importKey('raw', Buffer.from(v.key, 'hex'), 'AES-GCM', false, ['decrypt']);
  const plain = await openFileContainer(Buffer.from(v.container, 'hex'), key, v.keyId);
  assert.equal(new TextDecoder().decode(plain), v.plaintext);
  await assert.rejects(openFileContainer(Buffer.from(v.container, 'hex'), key, 'transcript:room-other'), /another key id/);
});
