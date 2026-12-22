import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import {
  TransitError,
  TransitKeys,
  frameFile,
  open,
  parseOwnKeys,
  parsePeerKeys,
  parseTransitKeyHeader,
  seal,
  unframeFile,
} from './transit.js';

// The vector both halves pin: these two scalars must derive this key on the Rust side too
// (apps/encryption-rust/src/transit_keys.rs, `transformer_seal_matches_the_transformer_vector`).
// A change here is a change to the wire format: both tests fail together, or the protocol is broken.
const ENC_PRIVATE_HEX = `${'1'.repeat(63)}7`;
const TRANSFORMER_PRIVATE_HEX = `${'2'.repeat(63)}9`;
const DERIVED_KEY_HEX = '66ed3974f3127cc42c827fe624c4253e1c47b927e40b6920cee9e6217a74f42e';
const ENC_VERSION = 3;
const TRANSFORMER_VERSION = 6;

function encPoint(): Buffer {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(ENC_PRIVATE_HEX, 'hex'));
  return ecdh.getPublicKey();
}

function keys(required = false): TransitKeys {
  return new TransitKeys({
    own: parseOwnKeys(`${TRANSFORMER_VERSION}:${TRANSFORMER_PRIVATE_HEX}`),
    peers: parsePeerKeys(`${ENC_VERSION}:${encPoint().toString('base64')}`),
    required,
  });
}

const ref = { encVersion: ENC_VERSION, transformerVersion: TRANSFORMER_VERSION };

test('the derived key matches the vector the Rust half pins', () => {
  assert.equal(keys().key(ref).toString('hex'), DERIVED_KEY_HEX);
});

test('the pinned envelopes open: the same bytes the Rust half opens', () => {
  // Sealed under the vector's key with a fixed IV, so both halves can assert the same base64.
  // They pin the envelope too (`iv || ciphertext || tag`), not only the key agreement.
  const key = keys().key(ref);
  const sealedJson = 'AAECAwQFBgcICQoLZ5CZodqyGKaBDaBOSUkDk3p/9zf0es8PM2Wrfg==';
  const sealedFile =
    'AAECAwQFBgcICQoLHLLwlMT9De3XM7NSf7vYPo7hZ5oL3NZPIBKwGgehDzpbgTyMvNmgptQQYevLz82pGU6YmG2U8xdRPy/B6M7IMqYU3uYEaTPiPLmteD9dtr9qwXP4qJ9d3sw0';
  assert.equal(open(key, Buffer.from(sealedJson, 'base64')).toString('utf8'), '{"items":[]}');
  const framed = unframeFile(open(key, Buffer.from(sealedFile, 'base64')));
  assert.deepEqual(framed.meta, { fileName: 'notes.txt', mimeType: 'text/plain', profile: 'text' });
  assert.equal(framed.bytes.toString('utf8'), 'hello');
});

test('a derived key is reused, not agreed again per request', () => {
  const transit = keys();
  assert.equal(transit.key(ref), transit.key(ref));
});

test('an unknown key version on either side is refused, never guessed', () => {
  const transit = keys();
  assert.throws(() => transit.key({ encVersion: ENC_VERSION, transformerVersion: 7 }), TransitError);
  assert.throws(() => transit.key({ encVersion: 4, transformerVersion: TRANSFORMER_VERSION }), TransitError);
});

test('sealing round-trips, and a tampered envelope does not open', () => {
  const key = keys().key(ref);
  const sealed = seal(key, Buffer.from('{"items":[]}', 'utf8'));
  assert.equal(open(key, sealed).toString('utf8'), '{"items":[]}');

  const flipped = Buffer.from(sealed);
  flipped[flipped.length - 1] ^= 1;
  assert.throws(() => open(key, flipped), TransitError);
  assert.throws(() => open(key, sealed.subarray(0, 20)), TransitError);
});

test('another key pair cannot open what was sealed to ours', () => {
  const sealed = seal(keys().key(ref), Buffer.from('secret', 'utf8'));
  const other = new TransitKeys({
    own: parseOwnKeys(`${TRANSFORMER_VERSION}:${'3'.repeat(63)}1`),
    peers: parsePeerKeys(`${ENC_VERSION}:${encPoint().toString('base64')}`),
    required: false,
  });
  assert.throws(() => open(other.key(ref), sealed), TransitError);
});

test('a file frames its name and type with its bytes', () => {
  const bytes = Buffer.from([0, 1, 2, 255]);
  const framed = frameFile({ fileName: 'contrat é.pdf', mimeType: 'application/pdf' }, bytes);
  const back = unframeFile(framed);
  assert.deepEqual(back.meta, { fileName: 'contrat é.pdf', mimeType: 'application/pdf' });
  assert.deepEqual([...back.bytes], [...bytes]);

  const withProfile = unframeFile(frameFile({ fileName: 'a.txt', mimeType: 'text/plain', profile: 'text' }, Buffer.alloc(0)));
  assert.equal(withProfile.meta.profile, 'text');
  assert.equal(withProfile.bytes.length, 0);
});

test('a framed file with a length past its end is refused', () => {
  const framed = frameFile({ fileName: 'a', mimeType: 'text/plain' }, Buffer.from('x'));
  framed.writeUInt32BE(framed.length, 0);
  assert.throws(() => unframeFile(framed), TransitError);
  assert.throws(() => unframeFile(Buffer.from([0, 0])), TransitError);
});

test('malformed key material is refused at startup, not at the first request', () => {
  assert.throws(() => parseOwnKeys('6:nothex'), /32-byte hex private key/);
  assert.throws(() => parseOwnKeys('x:' + TRANSFORMER_PRIVATE_HEX), /not a key version/);
  assert.throws(() => parseOwnKeys(`6:${TRANSFORMER_PRIVATE_HEX},6:${TRANSFORMER_PRIVATE_HEX}`), /version twice/);
  assert.throws(() => parsePeerKeys('3:' + Buffer.alloc(65).toString('base64')), /uncompressed P-256 point/);
  assert.throws(() => parsePeerKeys('3:' + Buffer.from('short').toString('base64')), /uncompressed P-256 point/);
  assert.deepEqual(parseOwnKeys(''), []);
  assert.deepEqual(parsePeerKeys('  '), []);
});

test('the key header names both versions, and anything else is not a sealed request', () => {
  assert.deepEqual(parseTransitKeyHeader('3.6'), { encVersion: 3, transformerVersion: 6 });
  for (const bad of [undefined, '', '3', '3.6.9', 'a.6', '3.-1', ['3.6']]) {
    assert.equal(parseTransitKeyHeader(bad as string | undefined), null, `${JSON.stringify(bad)} is not a key header`);
  }
});
