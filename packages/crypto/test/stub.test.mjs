import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fetchEncryptionConfig,
  getClientManifest,
  refreshClientManifest,
  decryptTransitFields,
  createDecryptingWebSocket,
  createEncryptingWebSocket,
  isSyncEncryptionInstalled,
  mapUnreadable,
  nestedPathsOf,
  isClientEncryptedFileRoute,
  isPlaintextFileRoute,
  parseFileHeader,
  encryptField,
  generateTransitKeyPair,
  indexedDbTransitKeyStore,
  TransitKeyUnavailableError,
  isTransitCiphertextValue,
  toBase64,
  fromBase64,
} from '../dist/index.js';
import { isEncryptedBlob, sealBlob } from '../dist/canvasBlob.js';
import { CryptoUnavailableError } from '../dist/unavailable.js';

test('client encryption is reported off', async () => {
  const config = await fetchEncryptionConfig();
  assert.equal(config.clientEncryptionEnabled, false);
  assert.equal(config.apiClientEncryptionEnabled, false);
  assert.deepEqual(config.encryptedFields, {});
});

test('no manifest exists', async () => {
  assert.equal(getClientManifest(), null);
  assert.equal(await refreshClientManifest(), null);
});

test('sync and transit values pass through', async () => {
  const value = { a: 'b' };
  assert.equal(await decryptTransitFields(value, null), value);
  assert.equal(createDecryptingWebSocket(WebSocket, () => null), WebSocket);
  assert.equal(createEncryptingWebSocket(WebSocket, () => null), WebSocket);
  assert.equal(isSyncEncryptionInstalled(), false);
  const fields = { t: { fields: ['config.a'], workspaceIds: 'all' } };
  assert.equal(nestedPathsOf(fields, 't').size, 0);
  assert.equal(mapUnreadable(nestedPathsOf(fields, 't'), 'config', value, () => 'x'), value);
});

test('files travel as plaintext on every route', () => {
  assert.equal(isClientEncryptedFileRoute('POST', '/api/files/upload'), false);
  assert.equal(isPlaintextFileRoute('GET', '/api/files/x'), true);
  assert.equal(parseFileHeader(new Uint8Array([1, 2, 3])), null);
});

test('operations that need encryption throw', async () => {
  await assert.rejects(encryptField('x', null), CryptoUnavailableError);
  await assert.rejects(generateTransitKeyPair(), CryptoUnavailableError);
  await assert.rejects(sealBlob(null, 'aad', 'x'), CryptoUnavailableError);
  await assert.rejects(indexedDbTransitKeyStore.getOrCreate('ws1'), TransitKeyUnavailableError);
});

test('format helpers still work', () => {
  assert.equal(isEncryptedBlob({ _enc: 'v1', data: '' }), true);
  assert.equal(isEncryptedBlob([]), false);
  assert.equal(isTransitCiphertextValue('ENC: plan'), false);
  assert.deepEqual(fromBase64(toBase64(new Uint8Array([1, 2, 255]))), new Uint8Array([1, 2, 255]));
});
