import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { clientEncryptsField, encryptBodyWithRule } from '../dist/crypto/manifest-encrypt.js';

const encrypt = async field => `CEK(${field.value})`;

test('a plaintextFields rule encrypts every non-empty top-level string it does not list', async () => {
  const rule = { type: 'MUTATOR', value: 'role.create', revision: 1, plaintextFields: ['id', 'name', 'timestamp'] };
  const { body, unknownKeys } = await encryptBodyWithRule(
    { id: 'r1', name: 'Admins', description: 'secret', newField: 'x', empty: '', timestamp: 5, tags: ['a'] },
    rule,
    undefined,
    encrypt,
  );
  assert.deepEqual(body, { id: 'r1', name: 'Admins', description: 'CEK(secret)', newField: 'CEK(x)', empty: '', timestamp: 5, tags: ['a'] });
  assert.deepEqual(unknownKeys, []);
});

test('a fields rule encrypts only its client fields and reports the fields it does not name', async () => {
  const rule = { type: 'REQUEST', value: 'POST /x', revision: 1, fields: { content: { client: true, transform: 'MASTER_DEK' }, msgType: { client: false, transform: 'NONE' } } };
  const { body, unknownKeys } = await encryptBodyWithRule({ content: 'hi', msgType: 'USER', extra: 'x' }, rule, undefined, encrypt);
  assert.deepEqual(body, { content: 'CEK(hi)', msgType: 'USER', extra: 'x' });
  assert.deepEqual(unknownKeys, ['extra']);
  assert.equal(clientEncryptsField(rule, 'extra'), undefined);
});
