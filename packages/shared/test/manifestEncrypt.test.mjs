import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { clientEncryptsField, encryptBodyWithRule, findRequestRule } from '../dist/crypto/manifest-encrypt.js';

const encrypt = async value => `CEK(${value})`;

test('a plaintextFields rule encrypts every non-empty top-level string it does not list', async () => {
  const rule = { type: 'MUTATOR', value: 'role.create', revision: 1, plaintextFields: ['id', 'name', 'timestamp'] };
  const { body, unknownKeys } = await encryptBodyWithRule(
    { id: 'r1', name: 'Admins', description: 'secret', newField: 'x', empty: '', timestamp: 5, tags: ['a'] },
    rule,
    encrypt,
  );
  assert.deepEqual(body, { id: 'r1', name: 'Admins', description: 'CEK(secret)', newField: 'CEK(x)', empty: '', timestamp: 5, tags: ['a'] });
  assert.deepEqual(unknownKeys, []);
});

test('a fields rule encrypts only its client fields and reports the fields it does not name', async () => {
  const rule = { type: 'REQUEST', value: 'POST /x', revision: 1, fields: { content: { client: true, transform: 'MASTER_DEK' }, msgType: { client: false, transform: 'NONE' } } };
  const { body, unknownKeys } = await encryptBodyWithRule({ content: 'hi', msgType: 'USER', extra: 'x' }, rule, encrypt);
  assert.deepEqual(body, { content: 'CEK(hi)', msgType: 'USER', extra: 'x' });
  assert.deepEqual(unknownKeys, ['extra']);
  assert.equal(clientEncryptsField(rule, 'extra'), undefined);
});

test('where two routes match, the rule with the more specific one is found, whatever their order', () => {
  const update = { type: 'REQUEST', value: 'POST /tickets/:ticketId', revision: 1, plaintextFields: ['title'] };
  const bulkTags = { type: 'REQUEST', value: 'POST /tickets/bulk-tags', revision: 1, plaintextFields: ['ticketIds', 'tags'] };
  for (const rules of [[update, bulkTags], [bulkTags, update]]) {
    const manifest = { schemaKey: 'default', version: 1, rules };
    assert.equal(findRequestRule(manifest, 'POST', '/api/tickets/bulk-tags'), bulkTags);
    assert.equal(findRequestRule(manifest, 'post', '/tickets/t1?x=1'), update);
    assert.equal(findRequestRule(manifest, 'GET', '/tickets/t1'), undefined);
  }
  // The first segment that differs decides: /a/:x/c beats /a/:x/:y, /a/b/:y beats /a/:x/c.
  const rules = ['GET /a/:x/:y', 'GET /a/:x/c', 'GET /a/b/:y'].map((value) => ({ type: 'REQUEST', value, revision: 1, plaintextFields: [] }));
  const manifest = { schemaKey: 'default', version: 1, rules };
  assert.equal(findRequestRule(manifest, 'GET', '/a/b/c').value, 'GET /a/b/:y');
  assert.equal(findRequestRule(manifest, 'GET', '/a/z/c').value, 'GET /a/:x/c');
  assert.equal(findRequestRule(manifest, 'GET', '/a/z/q').value, 'GET /a/:x/:y');
});
