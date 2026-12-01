import test from 'node:test';
import assert from 'node:assert/strict';

import { TransitKeyring, generateTransitKeyPair, toBase64 } from '../dist/crypto/keyring.js';
import { encryptField } from '../dist/crypto/field-decrypt.js';
import {
  clearClientManifest,
  getClientManifest,
  getClientManifestRaw,
  restoreClientManifest,
  setClientManifestKeyring,
} from '../dist/crypto/client-manifest.js';

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

async function keyring() {
  const pair = await generateTransitKeyPair();
  const server = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const published = { current: 1, keys: [{ version: 1, publicKey: toBase64(await crypto.subtle.exportKey('raw', server.publicKey)) }] };
  return new TransitKeyring(pair, published, async () => published);
}

const MANIFEST = { version: 4, tag: 't4', rules: [] };

test('restoreClientManifest decrypts a kept manifest with the current keyring', async () => {
  clearClientManifest();
  const ring = await keyring();
  const raw = await encryptField(JSON.stringify(MANIFEST), ring);
  setClientManifestKeyring(ring);
  assert.deepEqual(await restoreClientManifest(raw), MANIFEST);
  assert.deepEqual(getClientManifest(), MANIFEST);
  assert.equal(getClientManifestRaw(), raw);
});

test('restoreClientManifest rejects a manifest kept for another key', async () => {
  clearClientManifest();
  const raw = await encryptField(JSON.stringify(MANIFEST), await keyring());
  setClientManifestKeyring(await keyring());
  await assert.rejects(restoreClientManifest(raw));
  assert.equal(getClientManifest(), null);
  assert.equal(getClientManifestRaw(), null);
});
