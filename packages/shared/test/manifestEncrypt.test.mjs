import test from 'node:test';
import assert from 'node:assert/strict';

// Imports the BUILT output on purpose, like the other tests here.
import { clientEncryptsField, encryptBodyWithRule, encryptFormDataWithRule, findRequestRule, ruleSkipsTransform } from '../dist/crypto/manifest-encrypt.js';

const encrypt = async value => `CEK(${value})`;

test('a plaintextFields rule encrypts every non-empty string it does not list, at any depth', async () => {
  const rule = { type: 'MUTATOR', value: 'role.create', revision: 1, plaintextFields: ['id', 'name', 'timestamp'] };
  const { body, unknownKeys } = await encryptBodyWithRule(
    { id: 'r1', name: 'Admins', description: 'secret', newField: 'x', empty: '', timestamp: 5, tags: ['a'] },
    rule,
    encrypt,
  );
  assert.deepEqual(body, { id: 'r1', name: 'Admins', description: 'CEK(secret)', newField: 'CEK(x)', empty: '', timestamp: 5, tags: ['CEK(a)'] });
  assert.deepEqual(unknownKeys, []);
});

test('a listed path covers every leaf under it; the leaves no path covers are encrypted', async () => {
  // { a: { b: { c: unreadableString(), d, e } }, f: { g, h }, items: [{ id, text: unreadableString() }] }
  const rule = { type: 'MUTATOR', value: 'x.update', revision: 1, plaintextFields: ['a.b.d', 'a.b.e', 'f', 'items[].id'] };
  const fields = [];
  const { body } = await encryptBodyWithRule(
    { a: { b: { c: 'secret', d: 'D', e: 'E' } }, f: { g: 'G', h: ['H'] }, items: [{ id: '1', text: 't1' }, { id: '2', text: '' }] },
    rule,
    async (value, field) => { fields.push(field); return `CEK(${value})`; },
  );
  assert.deepEqual(body, { a: { b: { c: 'CEK(secret)', d: 'D', e: 'E' } }, f: { g: 'G', h: ['H'] }, items: [{ id: '1', text: 'CEK(t1)' }, { id: '2', text: '' }] });
  assert.deepEqual(fields.sort(), ['a.b.c', 'items[].text']);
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

test('a skipTransform REQUEST rule sends the body as it is, whatever plaintextFields says', async () => {
  const calls = [];
  const spy = async (value, field) => { calls.push(field); return `CEK(${value})`; };
  for (const extra of [{ plaintextFields: [] }, { plaintextFields: ['id'] }, {}]) {
    const rule = { type: 'REQUEST', value: 'POST /skip', revision: 1, skipTransform: true, ...extra };
    const input = { id: 'a', secret: 'b', nested: { c: 'd' } };
    const { body, unknownKeys } = await encryptBodyWithRule(input, rule, spy);
    assert.equal(body, input);
    assert.deepEqual(body, { id: 'a', secret: 'b', nested: { c: 'd' } });
    assert.deepEqual(unknownKeys, []);
    assert.equal(clientEncryptsField(rule, 'secret'), false);
    assert.equal(ruleSkipsTransform(rule), true);

    const form = new FormData();
    form.set('id', 'a');
    form.set('secret', 'b');
    const result = await encryptFormDataWithRule(form, rule, spy);
    assert.deepEqual(result.unknownKeys, []);
    assert.equal(form.get('secret'), 'b');
  }
  assert.deepEqual(calls, []);
});

test('skipTransform: false, absent, or on a MUTATOR rule leaves the normal rule behaviour', async () => {
  for (const rule of [
    { type: 'REQUEST', value: 'POST /x', revision: 1, plaintextFields: ['id'], skipTransform: false },
    { type: 'REQUEST', value: 'POST /x', revision: 1, plaintextFields: ['id'] },
    { type: 'MUTATOR', value: 'x.create', revision: 1, plaintextFields: ['id'], skipTransform: true },
  ]) {
    assert.equal(ruleSkipsTransform(rule), false);
    const { body } = await encryptBodyWithRule({ id: 'a', secret: 'b' }, rule, encrypt);
    assert.deepEqual(body, { id: 'a', secret: 'CEK(b)' });
    const form = new FormData();
    form.set('id', 'a');
    form.set('secret', 'b');
    await encryptFormDataWithRule(form, rule, encrypt);
    assert.equal(form.get('secret'), 'CEK(b)');
    assert.equal(form.get('id'), 'a');
  }
});

test('a skipTransform rule is still found for its route; no rule is still undefined', () => {
  const skip = { type: 'REQUEST', value: 'POST /uploads/:id', revision: 1, skipTransform: true, plaintextFields: [] };
  const manifest = { schemaKey: 'default', version: 1, tag: 't', rules: [skip] };
  assert.equal(findRequestRule(manifest, 'POST', '/api/uploads/u1'), skip);
  assert.equal(findRequestRule(manifest, 'POST', '/other'), undefined);
});
