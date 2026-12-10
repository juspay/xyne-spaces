import test from 'node:test';
import assert from 'node:assert/strict';

import { parseOpenedTranscript, SealedTranscriptError } from '../dist/crypto/sealed-transcript.js';

// The viewer gets a call's sealed transcript as any encrypted file (re-encrypted by the
// encryption service for its transit key, decrypted by the file interceptor); this parses the
// plaintext.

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
