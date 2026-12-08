import test from 'node:test';
import assert from 'node:assert/strict';

import { TransitKeyring, generateTransitKeyPair } from '../dist/crypto/keyring.js';
import { openSealedTranscript, SealedTranscriptError } from '../dist/crypto/sealed-transcript.js';
import { encodeFileHeader, fileChunkAad, openFileContainer } from '../dist/crypto/file-container.js';
import { readFileSync } from 'node:fs';

// The encryption service's session-grant (encryption-rust call_view_storage_grant) and the
// transcription agent's sealed object (the file container, XEF1, key id `transcript:<callId>`),
// built here with WebCrypto so the browser opener is checked against both. The cross-language
// vector at the end (test/vectors) is also checked by the agent's private xyne_object_crypto and
// the encryption service.

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const b64 = bytes => Buffer.from(bytes).toString('base64');
const enc = s => new TextEncoder().encode(s);

async function serverKey(version) {
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  return { version, publicKey: b64(await crypto.subtle.exportKey('raw', pair.publicKey)), privateKey: pair.privateKey };
}

/** HKDF(ECDH(server, client), salt = client || server, info = label || callId), as the service. */
async function grantKey(server, clientPublicKey, label, callId) {
  const clientPoint = Buffer.from(clientPublicKey, 'base64');
  const serverPoint = Buffer.from(server.publicKey, 'base64');
  const clientKey = await crypto.subtle.importKey('raw', clientPoint, ECDH, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: clientKey }, server.privateKey, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: Buffer.concat([clientPoint, serverPoint]), info: enc(label + callId) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
}

async function seal(key, plaintext, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt(aad ? { name: 'AES-GCM', iv, additionalData: aad } : { name: 'AES-GCM', iv }, key, plaintext));
  return { iv, ct };
}

const CALL = 'room-1';
const published = s => ({ current: s.version, keys: [{ version: s.version, publicKey: s.publicKey }] });

/** An XEF1 container of `plaintext` under `key`, as the agent (xyne_object_crypto) writes it. */
async function sealContainer(key, keyId, plaintext, chunkSize = 4096) {
  const header = encodeFileHeader(keyId, chunkSize, crypto.getRandomValues(new Uint8Array(16)));
  const parts = [header.bytes];
  const chunks = Math.max(1, Math.ceil(plaintext.length / chunkSize));
  for (let i = 0; i < chunks; i++) {
    const c = await seal(key, plaintext.slice(i * chunkSize, (i + 1) * chunkSize), fileChunkAad(header.bytes, i, i === chunks - 1));
    parts.push(c.iv, c.ct);
  }
  return Buffer.concat(parts);
}

async function setup({ grantCall = CALL, label = 'call-view-storage/v1', exp = Date.now() + 60_000, headerCall = CALL, filler = '' } = {}) {
  const server = await serverKey(2);
  const pair = await generateTransitKeyPair();
  const ring = new TransitKeyring(pair, published(server), async () => published(server));
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const callKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);

  const gk = await grantKey(server, pair.publicKey, label, CALL);
  const g = await seal(gk, enc(JSON.stringify({ k: b64(raw), call: grantCall, wk: 'x', exp })));
  const grant = b64(Buffer.concat([g.iv, g.ct]));

  const stats = { entryCount: 2, segmentCount: 2, speakerCount: 2, charCount: 9, durationSeconds: 40, firstTimestamp: 10, lastTimestamp: 50 };
  const formatted = '[00:00] Asha: hi\n[00:40] Ravi: bye\n' + filler;
  const numbered = '[1] [00:00] Asha: hi\n[2] [00:40] Ravi: bye\n';
  const body = enc(JSON.stringify({ entries: [{ user: 'Asha', text: 'hi', timestamp: 10 }], formatted, numbered, stats }));
  const sealed = b64(await sealContainer(callKey, `transcript:${headerCall}`, body));
  return { ring, answer: { callId: CALL, sealed, grant, keyVersion: 2 }, formatted, numbered, stats };
}

test('opens a sealed transcript with the session grant', async () => {
  const { ring, answer, formatted, numbered, stats } = await setup();
  const opened = await openSealedTranscript(ring, answer);
  assert.equal(opened.formatted, formatted);
  assert.equal(opened.numbered, numbered);
  assert.deepEqual(opened.stats, stats);
  assert.equal(opened.entries[0].text, 'hi');
});

test('refuses a grant for another call, past expiry, or under another label', async () => {
  await assert.rejects(openSealedTranscript((await setup({ grantCall: 'room-2' })).ring, (await setup({ grantCall: 'room-2' })).answer), SealedTranscriptError);
  // Past the 30 s clock-skew allowance.
  const expired = await setup({ exp: Date.now() - 31_000 });
  await assert.rejects(openSealedTranscript(expired.ring, expired.answer), /expired/);
  const agentGrant = await setup({ label: 'call-storage/v1' });
  await assert.rejects(openSealedTranscript(agentGrant.ring, agentGrant.answer), /does not open with this session key/);
});

test('opens a transcript spanning several chunks', async () => {
  const { ring, answer, formatted } = await setup({ filler: 'x'.repeat(10_000) });
  assert.equal((await openSealedTranscript(ring, answer)).formatted, formatted);
});

test('a grant a few seconds past expiry still opens (clock skew)', async () => {
  const { ring, answer } = await setup({ exp: Date.now() - 5_000 });
  await openSealedTranscript(ring, answer);
});

test('refuses another session, another call object, a tampered or cut-off object', async () => {
  const a = await setup();
  const b = await setup();
  await assert.rejects(openSealedTranscript(b.ring, a.answer), /does not open with this session key/);

  const other = await setup({ headerCall: 'room-2' });
  await assert.rejects(openSealedTranscript(other.ring, other.answer), /another call/);

  const bytes = Buffer.from(a.answer.sealed, 'base64');
  bytes[bytes.length - 20] ^= 1;
  await assert.rejects(openSealedTranscript(a.ring, { ...a.answer, sealed: b64(bytes) }), /does not open with this call's key/);

  const long = await setup({ filler: 'x'.repeat(10_000) });
  const cut = Buffer.from(long.answer.sealed, 'base64').subarray(0, 41 + 4096 + 28);
  await assert.rejects(openSealedTranscript(long.ring, { ...long.answer, sealed: b64(cut) }), /does not open with this call's key/);
});

test("opens the cross-language vector (the agent's package and the encryption service check it too)", async () => {
  const v = JSON.parse(readFileSync(new URL('./vectors/xef1_transcript.json', import.meta.url), 'utf8'));
  const key = await crypto.subtle.importKey('raw', Buffer.from(v.key, 'hex'), 'AES-GCM', false, ['decrypt']);
  const plain = await openFileContainer(Buffer.from(v.container, 'hex'), key, v.keyId);
  assert.equal(new TextDecoder().decode(plain), v.plaintext);
  await assert.rejects(openFileContainer(Buffer.from(v.container, 'hex'), key, 'transcript:room-other'), /another key id/);
});
