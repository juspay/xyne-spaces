import test from 'node:test';
import assert from 'node:assert/strict';

import { TransitKeyring, generateTransitKeyPair, toBase64 } from '../dist/crypto/keyring.js';
import { decryptField, encryptField } from '../dist/crypto/field-decrypt.js';
import {
  decodeFieldPlaintext,
  decryptFieldValue,
  encodeFieldValue,
  encryptableFieldValue,
  encryptedFieldType,
  encryptFieldValue,
} from '../dist/crypto/field-codec.js';
import { clientFieldType, encryptBodyWithRule, encryptFormDataWithRule } from '../dist/crypto/manifest-encrypt.js';
import { decryptTransitFields } from '../dist/crypto/decrypt-transit-fields.js';
import { decryptPokeMessage } from '../dist/crypto/sync-decrypt.js';

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

async function keyring() {
  const pair = await generateTransitKeyPair();
  const server = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const published = { current: 1, keys: [{ version: 1, publicKey: toBase64(await crypto.subtle.exportKey('raw', server.publicKey)) }] };
  return new TransitKeyring(pair, published, async () => published);
}

test('string and json codecs round-trip their values', () => {
  for (const field of [
    { type: 'string', value: 'hello' },
    { type: 'string', value: '{"looks":"like json"}' },
    { type: 'string', value: '' },
    { type: 'json', value: { a: [1, 'x', { deep: true }], n: null } },
    { type: 'json', value: [1, 2, 3] },
    { type: 'json', value: 'a json string' },
    { type: 'json', value: 42 },
    { type: 'json', value: false },
  ]) {
    assert.deepEqual(decodeFieldPlaintext(encodeFieldValue(field)), field);
  }
});

test('a string plaintext is stored as it is; untagged plaintext decodes as a string', () => {
  assert.equal(encodeFieldValue({ type: 'string', value: 'plain' }), 'plain');
  assert.deepEqual(decodeFieldPlaintext('[1,2]'), { type: 'string', value: '[1,2]' });
});

test('encryptableFieldValue follows the declared type', () => {
  assert.deepEqual(encryptableFieldValue('string', 'x'), { type: 'string', value: 'x' });
  assert.equal(encryptableFieldValue('string', ''), null);
  assert.equal(encryptableFieldValue('string', 5), null);
  assert.equal(encryptableFieldValue('string', { a: 1 }), null);
  assert.deepEqual(encryptableFieldValue('json', { a: 1 }), { type: 'json', value: { a: 1 } });
  assert.deepEqual(encryptableFieldValue('json', []), { type: 'json', value: [] });
  assert.deepEqual(encryptableFieldValue('json', 'text'), { type: 'json', value: 'text' });
  assert.equal(encryptableFieldValue('json', null), null);
  assert.equal(encryptableFieldValue('json', undefined), null);
  assert.equal(encryptableFieldValue('json', new Date()), null, 'class instances are not JSON');
  assert.equal(encryptableFieldValue('json', { at: new Date() }), null);
  class Sentinel {}
  assert.equal(encryptableFieldValue('json', new Sentinel()), null, 'Prisma.JsonNull-like sentinels are skipped');
  const ciphertext = 'ENC:v1|dek1|' + 'A'.repeat(40);
  assert.equal(encryptableFieldValue('string', ciphertext), null);
  assert.equal(encryptableFieldValue('json', ciphertext), null);
});

test('encryptedFieldType reads jsonFields, tolerating a config without it', () => {
  assert.equal(encryptedFieldType({ jsonFields: ['sections'] }, 'sections'), 'json');
  assert.equal(encryptedFieldType({ jsonFields: ['sections'] }, 'title'), 'string');
  assert.equal(encryptedFieldType({}, 'sections'), 'string');
});

test('transit round trip keeps the JSON value', async () => {
  const ring = await keyring();
  const value = { steps: [{ id: 1, label: 'café ✓' }] };
  const ciphertext = await encryptFieldValue({ type: 'json', value }, ring);
  assert.ok(ciphertext.startsWith('ENC:v1|tk-1|'));
  assert.deepEqual(await decryptFieldValue(ciphertext, ring), value);
  assert.equal(await decryptFieldValue(await encryptField('plain', ring), ring), 'plain');
});

test('encryptBodyWithRule encrypts jsonFields whole and leaves other non-strings alone', async () => {
  const rule = { type: 'MUTATOR', value: 'x.update', revision: 1, plaintextFields: ['id'], jsonFields: ['actions'] };
  assert.equal(clientFieldType(rule, 'actions'), 'json');
  assert.equal(clientFieldType(rule, 'title'), 'string');
  const seen = [];
  const { body } = await encryptBodyWithRule(
    { id: 'n1', title: 'Hi', actions: { cta: 'open' }, attachments: [{ a: 1 }], count: 3, empty: '', none: null },
    rule,
    async (field, name) => {
      seen.push([name, field]);
      return `ENC(${name})`;
    },
  );
  assert.deepEqual(body, { id: 'n1', title: 'ENC(title)', actions: 'ENC(actions)', attachments: [{ a: 1 }], count: 3, empty: '', none: null });
  assert.deepEqual(seen, [['title', { type: 'string', value: 'Hi' }], ['actions', { type: 'json', value: { cta: 'open' } }]]);
});

test('encryptFormDataWithRule encrypts form text as strings', async () => {
  const rule = { type: 'REQUEST', value: 'POST /x', revision: 1, plaintextFields: [], jsonFields: ['meta'] };
  const form = new FormData();
  form.set('meta', '{"a":1}');
  const seen = [];
  await encryptFormDataWithRule(form, rule, async (field, name) => {
    seen.push(field);
    return `ENC(${name})`;
  });
  assert.deepEqual(seen, [{ type: 'string', value: '{"a":1}' }]);
  assert.equal(form.get('meta'), 'ENC(meta)');
});

test('decryptTransitFields restores JSON fields inside a response', async () => {
  const ring = await keyring();
  const sections = [{ title: 'Summary' }, { title: 'Actions' }];
  const response = { template: { id: 't1', sections: await encryptFieldValue({ type: 'json', value: sections }, ring), name: await encryptField('Daily', ring) } };
  assert.deepEqual(await decryptTransitFields(response, ring), { template: { id: 't1', sections, name: 'Daily' } });
});

test('decryptPokeMessage restores JSON fields in synced rows', async () => {
  const ring = await keyring();
  const metadata = { reporterEmail: 'a@b.c', flow: { step: 2 } };
  const message = ['pokePart', { pokeID: 'p1', rowsPatch: [
    { op: 'put', tableName: 'conversations', value: { conversationId: 'c1', metadata: await encryptFieldValue({ type: 'json', value: metadata }, ring) } },
  ] }];
  const out = await decryptPokeMessage(message, ring, { conversations: { fields: ['metadata'], enforceClientEncryption: true } });
  assert.deepEqual(out[1].rowsPatch[0].value, { conversationId: 'c1', metadata });
});

test('a JSON plaintext never decrypts to its tagged text through decryptField callers', async () => {
  const ring = await keyring();
  const ciphertext = await encryptFieldValue({ type: 'json', value: { a: 1 } }, ring);
  assert.ok((await decryptField(ciphertext, ring)).startsWith('\u0000json:'));
  assert.deepEqual(await decryptFieldValue(ciphertext, ring), { a: 1 });
});
