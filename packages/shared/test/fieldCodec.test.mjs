import test from 'node:test';
import assert from 'node:assert/strict';

import { TransitKeyring, generateTransitKeyPair, toBase64 } from '../dist/crypto/keyring.js';
import { decryptField, encryptField } from '../dist/crypto/field-decrypt.js';
import { decryptFieldValue, encryptFieldValue } from '../dist/crypto/field-codec.js';
import { decodePlaintext, encodePlaintext, holdsKind } from '../dist/enc-contracts/unreadable-kind.js';
import { encryptBodyWithRule, encryptFormDataWithRule } from '../dist/crypto/manifest-encrypt.js';
import { decryptTransitFields } from '../dist/crypto/decrypt-transit-fields.js';
import { decryptPokeMessage } from '../dist/crypto/sync-decrypt.js';
import { routeFieldKinds } from '../dist/enc-contracts/request-kinds.js';

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

async function keyring() {
  const pair = await generateTransitKeyPair();
  const server = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const published = { current: 1, keys: [{ version: 1, publicKey: toBase64(await crypto.subtle.exportKey('raw', server.publicKey)) }] };
  return new TransitKeyring(pair, published, async () => published);
}

test('each kind round-trips its values through its plaintext', () => {
  for (const field of [
    { kind: 'string', value: 'hello' },
    { kind: 'string', value: '{"looks":"like json"}' },
    { kind: 'string', value: '' },
    { kind: 'json', value: { a: [1, 'x', { deep: true }], n: null } },
    { kind: 'json', value: [1, 2, 3] },
    { kind: 'json', value: 'a json string' },
    { kind: 'json', value: 42 },
    { kind: 'json', value: null },
  ]) {
    assert.deepEqual(decodePlaintext(encodePlaintext(field.kind, field.value)), field);
  }
});

test('a string plaintext is the string itself; other kinds carry their tag', () => {
  assert.equal(encodePlaintext('string', 'plain'), 'plain');
  assert.equal(encodePlaintext('json', { a: 1 }), '\u0000json:{"a":1}');
  assert.deepEqual(decodePlaintext('[1,2]'), { kind: 'string', value: '[1,2]' });
  assert.throws(() => decodePlaintext('\u0000xml:<a/>'), /unknown plaintext kind "xml"/);
  assert.throws(() => decodePlaintext('\u0000string:x'), /unknown plaintext kind "string"/);
});

test('holdsKind checks a value against its declared kind', () => {
  assert.ok(holdsKind('string', 'x'));
  assert.ok(!holdsKind('string', 5));
  assert.ok(holdsKind('json', { a: [1] }));
  assert.ok(holdsKind('json', 'text'));
  assert.ok(!holdsKind('json', new Date()), 'class instances are not JSON');
  assert.ok(!holdsKind('json', { at: new Date() }));
  assert.ok(!holdsKind('json', Number.NaN));
});

test('transit encryption keeps the kind; decryptField alone sees the tagged text', async () => {
  const ring = await keyring();
  const ciphertext = await encryptFieldValue({ kind: 'json', value: { a: 1 } }, ring);
  assert.ok((await decryptField(ciphertext, ring)).startsWith('\u0000json:'));
  assert.deepEqual(await decryptFieldValue(ciphertext, ring), { a: 1 });
  assert.equal(await decryptFieldValue(await encryptField('plain', ring), ring), 'plain');
});

test('encryptBodyWithRule encrypts each field by the kind its contract declares', async () => {
  const rule = { type: 'MUTATOR', value: 'x.update', revision: 1, plaintextFields: ['id'] };
  const kinds = { title: 'string', actions: 'json' };
  const seen = [];
  const { body } = await encryptBodyWithRule(
    { id: 'n1', title: 'Hi', actions: { cta: 'open' }, attachments: ['a'], timestamp: 5, note: 'not in the contract', empty: '' },
    rule,
    kinds,
    async (field, name) => {
      seen.push([name, field]);
      return `ENC(${name})`;
    },
  );
  assert.deepEqual(body, { id: 'n1', title: 'ENC(title)', actions: 'ENC(actions)', attachments: ['a'], timestamp: 5, note: 'not in the contract', empty: '' });
  assert.deepEqual(seen, [['title', { kind: 'string', value: 'Hi' }], ['actions', { kind: 'json', value: { cta: 'open' } }]]);
});

test('encryptBodyWithRule refuses a value that is not of its declared kind', async () => {
  const rule = { type: 'MUTATOR', value: 'x.update', revision: 1, plaintextFields: [] };
  await assert.rejects(
    encryptBodyWithRule({ title: 5 }, rule, { title: 'string' }, async () => 'ENC'),
    /title is not a string value/,
  );
});

test('encryptBodyWithRule without a contract encrypts text only', async () => {
  const rule = { type: 'REQUEST', value: 'POST /legacy', revision: 1, fields: { content: { client: true, transform: 'MASTER_DEK' }, meta: { client: true, transform: 'MASTER_DEK' } } };
  const { body } = await encryptBodyWithRule({ content: 'hi', meta: { a: 1 } }, rule, undefined, async (field, name) => `ENC(${name}:${field.kind})`);
  assert.deepEqual(body, { content: 'ENC(content:string)', meta: { a: 1 } });
});

test('encryptFormDataWithRule encrypts form text as strings', async () => {
  const rule = { type: 'REQUEST', value: 'POST /x', revision: 1, plaintextFields: [] };
  const form = new FormData();
  form.set('meta', '{"a":1}');
  const seen = [];
  await encryptFormDataWithRule(form, rule, async (field, name) => {
    seen.push(field);
    return `ENC(${name})`;
  });
  assert.deepEqual(seen, [{ kind: 'string', value: '{"a":1}' }]);
  assert.equal(form.get('meta'), 'ENC(meta)');
});

test('routeFieldKinds reads a route contract by method and path', () => {
  assert.deepEqual(routeFieldKinds('POST', '/api/apps/chat/postMessage?x=1'), { text: 'string', markdownText: 'string' });
  assert.equal(routeFieldKinds('POST', '/no/such/route'), undefined);
});

test('decryptTransitFields restores JSON fields inside a response', async () => {
  const ring = await keyring();
  const sections = [{ title: 'Summary' }, { title: 'Actions' }];
  const response = { template: { id: 't1', sections: await encryptFieldValue({ kind: 'json', value: sections }, ring), name: await encryptField('Daily', ring) } };
  assert.deepEqual(await decryptTransitFields(response, ring), { template: { id: 't1', sections, name: 'Daily' } });
});

test('decryptPokeMessage restores JSON fields in synced rows', async () => {
  const ring = await keyring();
  const metadata = { reporterEmail: 'a@b.c', flow: { step: 2 } };
  const message = ['pokePart', { pokeID: 'p1', rowsPatch: [
    { op: 'put', tableName: 'conversations', value: { conversationId: 'c1', metadata: await encryptFieldValue({ kind: 'json', value: metadata }, ring) } },
  ] }];
  const out = await decryptPokeMessage(message, ring, { conversations: { fields: ['metadata'], enforceClientEncryption: true } });
  assert.deepEqual(out[1].rowsPatch[0].value, { conversationId: 'c1', metadata });
});
